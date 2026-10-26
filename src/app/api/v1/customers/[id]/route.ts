import { customers } from '@/fixtures/demo-data';
import { NextResponse } from 'next/server';
export async function GET(_req:Request, {params}:{params:Promise<{id:string}>}) { const {id}=await params; const c=customers.find(c=>c.id===id); return c?NextResponse.json({ok:true,data:c}):NextResponse.json({ok:false,error:{code:'NOT_FOUND',message:'Customer not found'}},{status:404}); }
