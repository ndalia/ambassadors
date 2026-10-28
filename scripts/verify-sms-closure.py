#!/usr/bin/env python3
"""Approved existing-target rollback tests; no setup, schema, credentials or provider I/O."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time
import uuid

TARGET = 'postgresql://neha@127.0.0.1:54329/ambassadors_sms_outbox_test'
ACCOUNT = 'AC' + 'a' * 32
SERVICE = 'MG' + 'b' * 32
ROOT = Path(__file__).resolve().parent.parent
APPROVED = {
    'supabase/proposed_migrations/sms_notification_outbox.sql': '49424cafc82bcdfa3f524365dee316ed9a0152415c798b592ee5c99cdca03058',
    'tests/server/fixtures/sms-candidate-auth.sql': '40f0c73577fa17ece0463878198702a630210725dbe63b9d53d2e7326410b3bf',
    'tests/server/fixtures/sms-candidate-seed.sql': '61191beb82060febe4e17f2b6d36c8e508d644db163a1e87eaff45e932bf22b7',
    'tests/server/fixtures/sms-outbox-regression.sql': '1005ee3ce61e7e354ccafcd39c9a32dee0e4642ad5adbd86d3ddc806e47fcbee',
}


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


def require(condition, code):
    if not condition:
        raise RuntimeError(code)


class Session:
    def __init__(self, run_id):
        self.name = 'sms-closure-' + run_id + '-' + uuid.uuid4().hex[:6]
        env = {'PATH': '/opt/homebrew/bin:/usr/bin:/bin', 'PGPASSFILE': '/dev/null',
               'PGSERVICEFILE': '/dev/null', 'PGCONNECT_TIMEOUT': '5', 'PGAPPNAME': self.name,
               'LANG': 'C', 'LC_ALL': 'C'}
        self.process = subprocess.Popen(['/opt/homebrew/bin/psql', '-X', '-qAt', '-w', '-d', TARGET,
                                         '-v', 'ON_ERROR_STOP=1'], env=env, stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
        self.output = queue.Queue()
        self.errors = []
        self.pending = None
        def read_output():
            for line in self.process.stdout:
                self.output.put(line.strip())
            self.output.put(None)
        def read_errors():
            for line in self.process.stderr:
                self.errors.append(line.strip())
        threading.Thread(target=read_output, daemon=True).start()
        threading.Thread(target=read_errors, daemon=True).start()
        identity = self.call("select json_build_object('database',current_database(),'host',host(inet_server_addr()),'port',inet_server_port(),'user',session_user,'pid',pg_backend_pid(),'started',(select backend_start::text from pg_stat_activity where pid=pg_backend_pid()));")
        require(identity['database'] == 'ambassadors_sms_outbox_test' and identity['host'] == '127.0.0.1'
                and identity['port'] == 54329 and identity['user'] == 'neha', 'EXACT_TARGET_REQUIRED')
        self.pid, self.started = identity['pid'], identity['started']

    def start(self, sql):
        require(self.pending is None, 'SESSION_ALREADY_BUSY')
        self.pending = 'barrier_' + uuid.uuid4().hex
        self.process.stdin.write(sql + '\nselect ' + literal(self.pending) + ';\n')
        self.process.stdin.flush()

    def finish(self):
        result = None
        deadline = time.monotonic() + 10
        while True:
            line = self.output.get(timeout=max(.001, deadline - time.monotonic()))
            require(line is not None, 'OWNED_SQL_SESSION_FAILED')
            if line == self.pending:
                self.pending = None
                return result
            if line:
                result = json.loads(line)

    def call(self, sql):
        self.start(sql)
        return self.finish()

    def begin(self):
        self.call("begin; set local statement_timeout='8s'; set local lock_timeout='5s'; set local idle_in_transaction_session_timeout='15s';")

    def rollback(self):
        self.call('rollback;')

    def close(self):
        if self.process.poll() is None:
            try:
                self.process.stdin.write('rollback;\n\\q\n')
                self.process.stdin.flush()
                self.process.wait(timeout=3)
            except (BrokenPipeError, subprocess.TimeoutExpired):
                # This closes only the psql child created by this harness, never an unrelated backend.
                self.process.terminate()
                self.process.wait(timeout=3)


def fixture(session):
    key = 'sms-closure-' + uuid.uuid4().hex
    session.begin()
    return session.call("""do $$declare c jsonb;m jsonb;t jsonb;r jsonb;begin
 c:=public.ambassadors_sms_register_contact('northline','manager_demo','maya','+12025550123',%s,%s,gen_random_uuid(),clock_timestamp()+interval '2 hours',%s);
 m:=public.ambassadors_sms_grant_consent('northline','maya',(c->>'id')::uuid,600,%s);
 perform public.ambassadors_bootstrap_customer_agent('northline','maya',%s);
 t:=public.ambassadors_create_agent_task('northline','maya',jsonb_build_object('kind','prepare_recommendations','idempotencyKey',%s));
 r:=public.ambassadors_sms_enqueue('northline','maya',jsonb_build_object('taskId',t->>'id','taskVersion',0,'contactId',c->>'id','contactRevision',1,'consentId',m->>'id','expiresAtMs',floor(extract(epoch from clock_timestamp()+interval '3 minutes')*1000),'idempotencyKey',%s,'fingerprint',repeat('a',64)));
 perform set_config('ambassadors.sms_closure_fixture',jsonb_build_object('id',r->>'id','contact',c->>'id','consent',m->>'id','task',t->>'id')::text,true);
end$$;select current_setting('ambassadors.sms_closure_fixture')::jsonb;""" % tuple(map(literal, [ACCOUNT, SERVICE, key+'-contact', key+'-consent', key+'-bootstrap', key+'-task', key+'-enqueue'])))


def claim(session, f):
    return session.call("select public.ambassadors_sms_claim('northline','maya',%s,%s);" % (literal(f['id']), literal('closure-claim-'+uuid.uuid4().hex)))


def begin_send(session, f, work):
    return session.call("select to_jsonb(public.ambassadors_sms_begin_send('northline','maya',%s,%s,%s));" % (literal(f['id']), work['revision'], literal(work['attemptId'])))


def settle(session, f, work, result):
    return session.call("select public.ambassadors_sms_settle('northline','maya',%s,%s,%s,%s::jsonb,null);" % (literal(f['id']), work['revision'], literal(work['attemptId']), literal(json.dumps(result))))


def callback(session, f, work, sid, status):
    session.call("select to_jsonb(public.ambassadors_sms_apply_status('northline',%s,%s,%s,%s,%s,%s,null));" % tuple(map(literal, [f['id'], work['attemptId'], ACCOUNT, SERVICE, sid, status])))


def receipt(session, f):
    return session.call("select public.ambassadors_sms_get_receipt('northline','maya',%s);" % literal(f['id']))


def wait_blocked(observer, blocker, waiter, expected_granted):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        evidence = observer.call("select json_build_object('blockers',pg_blocking_pids(%d),'wait',(select wait_event_type from pg_stat_activity where pid=%d),'grantedAdvisory',(select count(*) from pg_locks where pid=%d and locktype='advisory' and granted),'waitingAdvisory',(select count(*) from pg_locks where pid=%d and locktype='advisory' and not granted));" % (waiter.pid, waiter.pid, waiter.pid, waiter.pid))
        if blocker.pid in evidence['blockers'] and evidence['wait'] == 'Lock' and evidence['waitingAdvisory'] == 1:
            require(evidence['grantedAdvisory'] == expected_granted, 'UNEXPECTED_LOCK_ACQUISITION_ORDER')
            return evidence
        time.sleep(.02)
    raise RuntimeError('OBSERVABLE_LOCK_BARRIER_NOT_REACHED')


def terminate_owned(observer, session):
    result = observer.call("select json_build_object('terminated',pg_terminate_backend(pid)) from pg_stat_activity where pid=%d and application_name=%s and backend_start=%s::timestamptz and datname='ambassadors_sms_outbox_test' and usename='neha';" % (session.pid, literal(session.name), literal(session.started)))
    require(result and result['terminated'], 'OWNED_SESSION_IDENTITY_CHANGED')
    # An idle psql reads stdin rather than polling the terminated server socket.
    session.process.stdin.write('\\q\n')
    session.process.stdin.flush()
    session.process.wait(timeout=3)


def run():
    run_id = uuid.uuid4().hex[:10]
    sessions = []
    results = []
    def open_session():
        s = Session(run_id)
        sessions.append(s)
        return s
    observer = open_session()
    try:
        baseline = observer.call("select json_build_object('others',(select count(*) from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()),'mutable',(select count(*) from ambassadors_sms_private.contacts)+(select count(*) from ambassadors_sms_private.consents)+(select count(*) from ambassadors_sms_private.outbox)+(select count(*) from ambassadors_sms_private.callbacks)+(select count(*) from public.mutation_receipts)+(select count(*) from public.agent_tasks)+(select count(*) from public.customer_agents)+(select count(*) from auth.users)+(select count(*) from auth.sessions)+(select count(*) from public.orders)+(select count(*) from public.action_receipts),'events',(select count(*) from public.agent_events));")
        require(baseline == {'others': 0, 'mutable': 0, 'events': 0}, 'UNCHANGED_EMPTY_MUTABLE_BASELINE_REQUIRED')
        # Retention holds the same full ordered lock set for different limits and UUID orders.
        for limits in [(1, 100), (100, 1)]:
            a, b = open_session(), open_session()
            for s, customer, digit in [(a, 'maya', 'f'), (b, 'priya', '1')]:
                s.begin()
                s.call("insert into ambassadors_sms_private.contacts(id,org_id,customer_id,phone_e164,account_sid,service_sid,evidence_id,verified_by,created_at,verified_until) values(%s,'northline',%s,%s,%s,%s,gen_random_uuid(),'manager_demo',clock_timestamp()-interval '2 hours',clock_timestamp()-interval '1 hour');" % tuple(map(literal, [digit*8+'-'+digit*4+'-4'+digit*3+'-8'+digit*3+'-'+digit*12, customer, '+1202555012'+('3' if customer == 'maya' else '5'), ACCOUNT, SERVICE])))
            first = a.call("select public.ambassadors_sms_scrub_expired('northline','manager_demo',%s,%d);" % (literal('closure-retention-'+uuid.uuid4().hex), limits[0]))
            b.start("select public.ambassadors_sms_scrub_expired('northline','manager_demo',%s,%d);" % (literal('closure-retention-'+uuid.uuid4().hex), limits[1]))
            evidence = wait_blocked(observer, a, b, 0)
            a.rollback()
            second = b.finish()
            require(first['contactsScrubbed'] == second['contactsScrubbed'] == 1, 'RETENTION_BATCH_LOST_OWN_FIXTURE')
            b.rollback(); a.close(); b.close()
            results.append({'case': 'retention_order_limits_%d_%d' % limits, 'status': 'PASSED', 'barrier': evidence})
        # Real competing claim waits on the owner; owner crash rolls its private fixture back.
        a, b = open_session(), open_session()
        f = fixture(a); work = claim(a, f)
        require(work is not None, 'CLAIM_NOT_CREATED')
        b.begin()
        b.start("do $$begin perform public.ambassadors_sms_claim('northline','maya',%s,%s);raise exception 'EXPECTED_MISSING_AFTER_CRASH';exception when raise_exception then if sqlerrm<>'NOT_FOUND' then raise;end if;end$$;select json_build_object('missingAfterOwnerCrash',true);" % (literal(f['id']), literal('closure-competing-claim-'+uuid.uuid4().hex)))
        evidence = wait_blocked(observer, a, b, 0)
        terminate_owned(observer, a)
        require(b.finish()['missingAfterOwnerCrash'], 'CRASH_ROLLBACK_FAILED')
        b.rollback(); b.close()
        results.append({'case': 'claim_contention_and_owned_crash_rollback', 'status': 'PASSED', 'barrier': evidence, 'limit': 'Fixture was uncommitted; this is not durable claim reclaim proof.'})
        # Lease-expiry reclaim, stale attempts and one begin_send; no external send occurs.
        a = open_session(); f = fixture(a); old = claim(a, f)
        a.call("update ambassadors_sms_private.outbox set claim_until=clock_timestamp()-interval '1 microsecond' where id=%s;" % literal(f['id']))
        new = claim(a, f)
        require(new['attemptId'] != old['attemptId'] and new['revision'] > old['revision'], 'LEASE_RECLAIM_NOT_FENCED')
        require(not begin_send(a, f, old) and begin_send(a, f, new) and not begin_send(a, f, new), 'DUPLICATE_OR_STALE_BEGIN_SEND')
        unknown = {'kind': 'unknown', 'code': 'PROVIDER_RESULT_UNKNOWN'}
        require(settle(a, f, new, unknown)['state'] == 'unknown' and claim(a, f) is None, 'AMBIGUOUS_ATTEMPT_RECLAIMED')
        # A retention batch blocks on the live callback/settlement transaction after Jordan.
        b = open_session(); b.begin()
        b.start("select public.ambassadors_sms_scrub_expired('northline','manager_demo',%s,100);" % literal('closure-live-retention-'+uuid.uuid4().hex))
        evidence = wait_blocked(observer, a, b, 1)
        sid = 'SM' + 'e' * 32
        callback(a, f, new, sid, 'delivered')
        events = a.call("select to_jsonb(count(*)) from public.agent_events;")
        callback(a, f, new, sid, 'delivered')
        require(a.call("select to_jsonb(count(*)) from public.agent_events;") == events, 'DUPLICATE_CALLBACK_EFFECT')
        callback(a, f, new, sid, 'queued')
        require(receipt(a, f)['state'] == 'delivered' and settle(a, f, new, unknown)['state'] == 'delivered', 'AMBIGUITY_RECONCILIATION_REGRESSED')
        effects = a.call("select json_build_object('sends',(select count(*) from public.agent_events where event_type='sms_sending'),'orders',(select count(*) from public.orders),'receipts',(select count(*) from public.action_receipts),'taskState',(select state from public.agent_tasks where id=%s),'taskVersion',(select version from public.agent_tasks where id=%s));" % (literal(f['task']), literal(f['task'])))
        require(effects == {'sends': 1, 'orders': 0, 'receipts': 0, 'taskState': 'queued', 'taskVersion': 0}, 'DUPLICATE_OR_BUSINESS_EFFECT')
        a.rollback(); require(b.finish() == {'contactsScrubbed': 0, 'callbacksPurged': 0, 'providerIdsScrubbed': 0}, 'RETENTION_SAW_ROLLED_BACK_FIXTURE')
        b.rollback(); a.close(); b.close()
        results.append({'case': 'lease_reclaim_ambiguity_callback_settlement_vs_retention', 'status': 'PASSED', 'barrier': evidence, 'effects': effects})
        # A crashed sending/unknown transaction cannot leave fixture state or locks behind.
        a = open_session(); f = fixture(a); work = claim(a, f)
        require(begin_send(a, f, work), 'CRASH_SEND_BEGIN_FAILED')
        settle(a, f, work, unknown); terminate_owned(observer, a)
        require(observer.call("select to_jsonb(count(*)) from ambassadors_sms_private.outbox;") == 0, 'CRASH_UNKNOWN_FIXTURE_LEAK')
        results.append({'case': 'owned_unknown_transaction_crash_rollback', 'status': 'PASSED', 'limit': 'No external HTTP was called; durable unknown recovery needs committed fixtures.'})
        # Historical row is inserted as a fixture, never by rewriting immutable production timestamps.
        a = open_session(); f = fixture(a)
        historical = str(uuid.uuid4()); attempt = str(uuid.uuid4()); sid = 'SM' + 'd' * 32
        a.call("insert into ambassadors_sms_private.consents(id,org_id,customer_id,contact_id,granted_at,expires_at,revoked_at) values(gen_random_uuid(),'northline','maya',%s,clock_timestamp()-interval '31 days',clock_timestamp()-interval '31 days'+interval '30 minutes',clock_timestamp()-interval '31 days');insert into ambassadors_sms_private.outbox(id,org_id,customer_id,task_id,task_version,contact_id,contact_revision,consent_id,idempotency_key,fingerprint,expires_at,state,attempt,attempt_id,provider_sid,provider_status,created_at,retain_until) select %s,'northline','maya',%s,0,%s,1,id,%s,repeat('d',64),clock_timestamp()-interval '31 days'+interval '3 minutes','accepted',1,%s,%s,'sent',clock_timestamp()-interval '31 days',clock_timestamp()-interval '1 day' from ambassadors_sms_private.consents where contact_id=%s and revoked_at is not null;" % tuple(map(literal, [f['contact'], historical, f['task'], f['contact'], 'closure-historical-'+uuid.uuid4().hex, attempt, sid, f['contact']])))
        original = a.call("select to_jsonb(o) from ambassadors_sms_private.outbox o where id=%s;" % literal(historical))
        events = a.call("select to_jsonb(count(*)) from public.agent_events;")
        key = literal('closure-provider-retention-'+uuid.uuid4().hex)
        cleanup = a.call("select public.ambassadors_sms_scrub_expired('northline','manager_demo',%s,1);" % key)
        after = a.call("select to_jsonb(o) from ambassadors_sms_private.outbox o where id=%s;" % literal(historical))
        require(cleanup == {'contactsScrubbed': 0, 'callbacksPurged': 0, 'providerIdsScrubbed': 1}, 'PROVIDER_ID_NOT_SCRUBBED')
        require(original.pop('provider_sid') == sid and after.pop('provider_sid') is None and original == after, 'RETENTION_CHANGED_TOMBSTONE')
        require(a.call("select public.ambassadors_sms_scrub_expired('northline','manager_demo',%s,1);" % key) == cleanup, 'RETENTION_REPLAY_CHANGED')
        require(a.call("select to_jsonb(count(*)) from public.agent_events;") == events, 'RETENTION_CHANGED_EXISTING_AUDIT')
        a.rollback(); a.close()
        results.append({'case': 'provider_id_retention_tombstone_and_replay', 'status': 'PASSED'})
    except Exception:
        for s in sessions:
            if s.errors:
                print(json.dumps({'ownedSession': s.name, 'diagnostics': s.errors}), file=sys.stderr)
        print(json.dumps({'completedCases': results}), file=sys.stderr)
        raise
    finally:
        for s in reversed(sessions):
            s.close()
    # All psql clients were created here, are reaped, and have closed their backend connections.
    require(all(s.process.poll() is not None for s in sessions), 'OWNED_PROCESS_LEAK')
    return {'status': 'PASSED_ROLLBACK_SQL_SCOPE_ONLY', 'target': TARGET, 'cases': results,
            'ownedSessionCount': len(sessions), 'ownedProcessesExited': True,
            'limits': ['No shared committed notification race or durable crash recovery proof',
                       'No official SDK/signature/Auth/provider/browser or actual send proof']}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--execute', action='store_true')
    args = parser.parse_args()
    hashes = {p: hashlib.sha256((ROOT/p).read_bytes()).hexdigest() for p in APPROVED}
    if not args.execute:
        return {'status': 'PLAN_ONLY_NO_DB_IO', 'target': TARGET, 'approvedHashesMatch': hashes == APPROVED}
    require(os.environ.get('AMBASSADORS_SMS_CLOSURE_APPROVED') == 'true'
            and os.environ.get('AMBASSADORS_SMS_TEST_DATABASE_URL') == TARGET, 'EXACT_TARGET_AND_APPROVAL_REQUIRED')
    require(hashes == APPROVED, 'APPROVED_SOURCE_HASH_CHANGED')
    return run()


if __name__ == '__main__':
    try:
        print(json.dumps(main()))
    except Exception as error:
        code = str(error) if isinstance(error, RuntimeError) else type(error).__name__
        print(json.dumps({'status': 'FAILED', 'code': code}), file=sys.stderr)
        sys.exit(1)
