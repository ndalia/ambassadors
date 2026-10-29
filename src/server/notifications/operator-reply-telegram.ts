import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CustomerReplyResponse } from '../../contracts';
import { operatorRepliesEnabled } from '../agents/operator-replies';
import { rpc } from '../db';
import { AppError } from '../errors';
import { resolveTelegramContact, type ResolvedTelegramContact } from './telegram-contacts';

const responseSchema = z.object({ id:z.uuid(),replyId:z.uuid(),customerId:z.string().min(1),text:z.string().min(1).max(4096),
  status:z.enum(['queued','running','accepted','failed','skipped','needs_attention']),createdBy:z.string(),createdAt:z.string(),updatedAt:z.string(),acceptedAt:z.string().nullable(),reasonCode:z.string().nullable() });
const claimSchema = z.object({ response:responseSchema,owner:z.uuid(),fence:z.number().int().positive(),contactId:z.uuid(),contactRevision:z.number().int().positive(),
  contactPurpose:z.enum(['transactional','transactional_and_proactive']),botDigest:z.string().regex(/^[a-f0-9]{64}$/),chatId:z.string().regex(/^[1-9][0-9]{0,19}$/),replyMessageId:z.string().regex(/^[1-9][0-9]{0,19}$/).refine(value=>Number.isSafeInteger(Number(value))) });
type Claim = z.infer<typeof claimSchema>;
type Binding = {p_id:string;p_owner:string;p_fence:number};
type Outcome = {status:'accepted'|'failed'|'unknown';messageId:string|null;errorCode:null|'PROVIDER_REJECTED'|'PROVIDER_OUTCOME_UNKNOWN'|'CONTACT_CHANGED'};
type Config = {token:string;botDigest:string};
type Api = {send(config:Config,input:{chatId:string;replyMessageId:string;text:string}):Promise<Outcome>};
type Store = {claim(owner:string):Promise<unknown>;guard(binding:Binding):Promise<unknown>;reserve(binding:Binding):Promise<unknown>;
  settle(binding:Binding,outcome:Outcome):Promise<unknown>;finish(binding:Binding):Promise<unknown>};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
function parsed(value:unknown):Claim {const result=claimSchema.safeParse(value);if(!result.success)throw new AppError('INTERNAL_ERROR','The operator-response claim could not be verified.');return result.data;}
function defaultStore():Store {return {
  claim:owner=>rpc('ambassadors_local_customer_reply_response_claim',{p_owner:owner,p_lease_seconds:120}),
  guard:binding=>rpc('ambassadors_local_customer_reply_response_guard',binding),
  reserve:binding=>rpc('ambassadors_local_customer_reply_response_reserve',binding),
  settle:(binding,outcome)=>rpc('ambassadors_local_customer_reply_response_settle',{...binding,p_status:outcome.status,p_message_id:outcome.messageId,p_error_code:outcome.errorCode}),
  finish:binding=>rpc('ambassadors_local_customer_reply_response_finish',binding),
};}
function createApi(fetchImpl:typeof fetch):Api {return {async send(config,input){
  let response:Response;let payload:unknown;
  const unknown:Outcome={status:'unknown',messageId:null,errorCode:'PROVIDER_OUTCOME_UNKNOWN'};
  try {
    response=await fetchImpl(`https://api.telegram.org/bot${config.token}/sendMessage`,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({chat_id:input.chatId,text:input.text,reply_parameters:{message_id:Number(input.replyMessageId),allow_sending_without_reply:false}}),signal:AbortSignal.timeout(10000)});
    payload=await response.json();
  }catch{return unknown;}
  if(!response.ok){return response.status>=400&&response.status<500&&response.status!==408
    ?{status:'failed',messageId:null,errorCode:'PROVIDER_REJECTED'}:unknown;}
  const result=z.object({ok:z.literal(true),result:z.object({message_id:z.number().int().positive().safe(),chat:z.object({id:z.union([z.number().int().safe(),z.string()])}),
    reply_to_message:z.object({message_id:z.number().int().positive().safe()})})}).safeParse(payload);
  if(!result.success||String(result.data.result.chat.id)!==input.chatId||String(result.data.result.reply_to_message.message_id)!==input.replyMessageId)return unknown;
  return {status:'accepted',messageId:String(result.data.result.message_id),errorCode:null};
}};}
export function createOperatorReplyProcessor(options:{env?:()=>NodeJS.ProcessEnv;store?:Store;api?:Api;fetchImpl?:typeof fetch;
  resolveContact?:typeof resolveTelegramContact;enabled?:()=>boolean}={}){
  const env=options.env??(()=>process.env);const store=options.store??defaultStore();const api=options.api??createApi(options.fetchImpl??fetch);
  const resolve=options.resolveContact??resolveTelegramContact;
  return {async processNext():Promise<{processed:boolean;responseId?:string;state?:CustomerReplyResponse['status']}>{
    if(!(options.enabled??operatorRepliesEnabled)())throw new AppError('NOT_CONFIGURED','Operator response delivery is disabled.');
    const token=env().TELEGRAM_BOT_TOKEN?.trim();
    if(!token||!/^\d{5,20}:[A-Za-z0-9_-]{20,120}$/.test(token))throw new AppError('NOT_CONFIGURED','The Telegram bot is not configured.');
    const config={token,botDigest:hash(token)};const owner=randomUUID();const initial=await store.claim(owner);
    if(!initial)return {processed:false};
    let claim=parsed(initial);const id=claim.response.id;const binding={p_id:id,p_owner:owner,p_fence:claim.fence};
    if(claim.owner!==owner)throw new AppError('INTERNAL_ERROR','The operator-response lease owner could not be verified.');
    const stopped=()=>({processed:true,responseId:id,state:claim.response.status});
    const guard=async()=>{claim=parsed(await store.guard(binding));return claim.response.status==='running';};
    const contactCurrent=async():Promise<boolean>=>{
      if(claim.botDigest!==config.botDigest)return false;
      const contact:ResolvedTelegramContact|null=await resolve(claim.response.customerId,'transactional',{contactId:claim.contactId,revision:claim.contactRevision});
      return Boolean(contact&&contact.id===claim.contactId&&contact.revision===claim.contactRevision&&contact.purpose===claim.contactPurpose
        &&contact.botDigest===claim.botDigest&&contact.chatId===claim.chatId);
    };
    if(!await guard())return stopped();
    const reserved=await store.reserve(binding);claim=parsed(reserved);
    const newlyReserved=z.object({newlyReserved:z.boolean()}).safeParse(reserved);
    if(!newlyReserved.success)throw new AppError('INTERNAL_ERROR','The operator-response reservation could not be verified.');
    if(claim.response.status!=='running')return stopped();
    if(newlyReserved.data.newlyReserved){
      if(!await guard())return stopped();
      let current=false;
      try{current=await contactCurrent();}catch(error){
        if(!(error instanceof AppError)||!['CONSENT_REQUIRED','NOT_FOUND','CONFLICT','UNAUTHORIZED'].includes(error.code))throw error;
      }
      let outcome:Outcome={status:'failed',messageId:null,errorCode:'CONTACT_CHANGED'};
      if(current){
        if(!await guard())return stopped();
        try{outcome=await api.send(config,{chatId:claim.chatId,replyMessageId:claim.replyMessageId,text:claim.response.text});}
        catch{outcome={status:'unknown',messageId:null,errorCode:'PROVIDER_OUTCOME_UNKNOWN'};}
      }
      // Save the original reservation's truthful provider evidence even after its lease expires.
      await store.settle(binding,outcome);
    }
    try{
      const finished=responseSchema.safeParse(await store.finish(binding));
      if(!finished.success)throw new AppError('INTERNAL_ERROR','The operator-response completion could not be verified.');
      return {processed:true,responseId:id,state:finished.data.status};
    }catch(error){
      if(error instanceof AppError&&error.code==='CONFLICT')return {processed:true,responseId:id};
      throw error;
    }
  }};
}
const processor=createOperatorReplyProcessor();
export const processNextOperatorReply=()=>processor.processNext();
