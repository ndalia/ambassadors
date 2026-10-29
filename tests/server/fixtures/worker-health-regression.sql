-- Run only after local-worker-health.sql, in the guarded local demo DB. All writes roll back.
begin;
do $$
declare p uuid:=gen_random_uuid();r ambassadors_local_worker_health.processes%rowtype;t timestamptz;d jsonb:='{"queue":"manual_experience","outcome":"error","errorCode":"INVALID_RESPONSE"}';j jsonb;begin
 perform public.ambassadors_local_worker_heartbeat(p,1,false,0,null);
 select * into r from ambassadors_local_worker_health.processes where id=p;
 perform public.ambassadors_local_worker_heartbeat(p,1,false,0,null);
 if (select last_seen_at from ambassadors_local_worker_health.processes where id=p)<>r.last_seen_at then raise exception 'Replay refreshed liveness';end if;
 begin perform public.ambassadors_local_worker_heartbeat(p,1,true,0,null);raise exception 'Changed replay accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 perform public.ambassadors_local_worker_heartbeat(p,2,false,1,d);
 select dispatch_observed_at into t from ambassadors_local_worker_health.processes where id=p;
 perform public.ambassadors_local_worker_heartbeat(p,3,false,1,d);
 if (select dispatch_observed_at from ambassadors_local_worker_health.processes where id=p)<>t then raise exception 'Repeated dispatch refreshed progress';end if;
 begin perform public.ambassadors_local_worker_heartbeat(p,2,false,1,d);raise exception 'Old sequence accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 begin perform public.ambassadors_local_worker_heartbeat(p,4,false,1,'{"queue":"manual_experience","outcome":"idle","errorCode":null}');raise exception 'Changed dispatch accepted';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 perform public.ambassadors_local_worker_heartbeat(p,4,true,1,d);
 begin perform public.ambassadors_local_worker_heartbeat(p,5,false,1,d);raise exception 'Stopped revived';exception when raise_exception then if sqlerrm<>'CONFLICT' then raise;end if;end;
 j:=public.ambassadors_local_worker_health();
 if jsonb_array_length(j->'queues')<>5 or not exists(select 1 from jsonb_array_elements(j->'queues') q where q->>'id'='customer_reply') then raise exception 'Incomplete snapshot';end if;
 if exists(select 1 from jsonb_array_elements(j->'queues') q where (q->>'expiredLeases')::bigint>(q->>'running')::bigint) then raise exception 'Expired lease count invalid';end if;
end $$;
rollback;
