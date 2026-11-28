"""Read-only, secret-free checks for isolated staging readiness."""
import logging
import os
from threading import Thread

logger=logging.getLogger('uvicorn.error')
from .telegram_setup import bot_token

def probe():
    """Attempt harmless SQL and S3 bucket existence checks, never returning secrets."""
    result={'database':'not_configured','storage':'not_configured'}
    url=os.getenv('DATABASE_URL')
    if url:
        try:
            import psycopg
            with psycopg.connect(url,connect_timeout=7) as conn:
                with conn.cursor() as cur:
                    cur.execute('SELECT 1 FROM public.recreation_jobs LIMIT 0')
            result['database']='ok'
        except Exception as exc:
            result['database']='failed:'+type(exc).__name__
    if (os.getenv('S3_BUCKET') and os.getenv('S3_ACCESS_KEY_ID')
            and os.getenv('S3_SECRET_ACCESS_KEY') and os.getenv('S3_ENDPOINT_URL')):
        try:
            from . import storage
            storage.client().head_bucket(Bucket=storage.bucket())
            result['storage']='ok'
        except Exception as exc:
            result['storage']='failed:'+type(exc).__name__
    return result

def probe_magi2_model():
    """Verify the real draft insert/update contract; always roll back.

    No job is committed, queued or sent to a provider. Refuse to run a
    write probe if user-defined database triggers or rewrite rules exist.
    """
    url=os.getenv('DATABASE_URL')
    owners=[int(x.strip()) for x in os.getenv('ALLOWED_TELEGRAM_USER_IDS','').split(',')
            if x.strip().isdigit()]
    if not url or not owners:
        return 'not_configured'
    conn=None
    try:
        import uuid
        import psycopg
        from psycopg.types.json import Jsonb
        conn=psycopg.connect(url,connect_timeout=7)
        with conn.cursor() as cur:
            cur.execute("SET LOCAL statement_timeout = '7s'")
            cur.execute("SET LOCAL lock_timeout = '3s'")
            cur.execute("""SELECT EXISTS (
                SELECT 1 FROM pg_trigger WHERE tgrelid='public.recreation_jobs'::regclass
                AND NOT tgisinternal AND tgenabled!='D'
            ) OR EXISTS (
                SELECT 1 FROM pg_rewrite WHERE ev_class='public.recreation_jobs'::regclass
                AND rulename!='_RETURN'
            )""")
            if cur.fetchone()[0]:
                return 'manual_review_triggers_or_rules'
            job_id=uuid.uuid4()
            owner=owners[0]
            cur.execute("""INSERT INTO public.recreation_jobs
                (job_id,chat_id,owner_id,checkpoint)
                VALUES (%s,%s,%s,%s) RETURNING model,state""",
                (job_id,owner,owner,Jsonb({})))
            initial=cur.fetchone()
            if initial!=('wan-3.0','DRAFT'):
                return 'unexpected_draft_default'
            cur.execute("""UPDATE public.recreation_jobs SET model=%s
                WHERE job_id=%s AND owner_id=%s AND state='DRAFT' RETURNING model""",
                ('magi-2',job_id,owner))
            if cur.fetchone()!=('magi-2',):
                return 'model_update_not_accepted'
            return 'passed'
    except Exception as exc:
        return 'failed:'+type(exc).__name__
    finally:
        if conn is not None:
            try:
                conn.rollback()
            finally:
                conn.close()


def log_startup_probe():
    try:
        status=probe()
        logger.info('STAGING_READINESS database=%s storage=%s telegram_token_present=%s webhook_secret_present=%s',
            status['database'],status['storage'],bool(bot_token()),
            bool(os.getenv('TELEGRAM_WEBHOOK_SECRET')))
        logger.info('MAGI2_DB_COMPATIBILITY result=%s rollback_only=true',probe_magi2_model())
        logger.info('WAN_CANARY_READINESS wavespeed_key_present=%s nicole_reference_count=%s canary_disabled=%s',
            bool(os.getenv('WAVESPEED_API_KEY')),
            sum(bool(v.strip()) for v in os.getenv('NICOLE_IDENTITY_URLS','').split(',')),
            os.getenv('ENABLE_PAID_GENERATION','false').strip().lower()!='true')
    except Exception as exc:
        logger.warning('STAGING_READINESS failed_to_complete exception_type=%s',type(exc).__name__)

def schedule_startup_probe():
    Thread(target=log_startup_probe,name='staging-readiness',daemon=True).start()
