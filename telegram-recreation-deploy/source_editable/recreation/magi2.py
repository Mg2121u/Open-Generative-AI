"""Opt-in MAGI-2 recreation preview. Separate provider and archive namespace.

Only owner-authorized, clothed, non-explicit recreations.
Never changes Wan defaults or reuses Wan paid steps.
"""
import math
import os
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlsplit
from . import db, ffmpeg, storage, provider, full_video, identity_qa

MODEL = 'sand-ai/magi-2/reference-to-video'
RUN_KEY = 'magi2_segmented_v2'
STEP_PREFIX = RUN_KEY + '_segment_'
DELIVERY = RUN_KEY + '_telegram_delivery'
RATE = 0.08
FPS = 25
MAX_SOURCE_SECONDS = 7200


def step_key(index):
    return f'{STEP_PREFIX}{index:04d}'


def completed_count(job_id):
    with db.connect() as conn:
        return conn.execute("""SELECT count(*) AS n FROM recreation_steps
            WHERE job_id=%s AND left(step_key,length(%s))=%s AND state='COMPLETED'""",
            (job_id,STEP_PREFIX,STEP_PREFIX)).fetchone()['n']

def enabled():
    return os.getenv('RECREATION_MAGI2_ENABLED', 'false').lower() == 'true'

def plan(duration):
    """Partition a source timeline deterministically; avoid tiny tail clips."""
    try:
        duration = float(duration)
    except (TypeError, ValueError):
        raise ValueError('Invalid MAGI-2 source duration') from None
    if not math.isfinite(duration) or not 4 <= duration <= MAX_SOURCE_SECONDS:
        raise ValueError('MAGI-2 source duration must be 4–7200 seconds, subject to the spending guard')
    total_ms = round(duration * 1000)
    count = (total_ms + 29999) // 30000
    segments = []
    for index in range(count):
        start_ms = index * total_ms // count
        end_ms = (index + 1) * total_ms // count
        length_ms = end_ms - start_ms
        output = (length_ms + 999) // 1000
        if not 4000 <= length_ms <= 30000 or not 4 <= output <= 30:
            raise ValueError('Invalid MAGI-2 section duration')
        # Round global boundaries rather than each section independently.
        # This prevents accumulated frame errors in the final 25fps timeline.
        frames = (end_ms * FPS + 500) // 1000 - (start_ms * FPS + 500) // 1000
        segments.append({'index': index, 'start': start_ms / 1000,
            'duration': length_ms / 1000, 'output_seconds': output,
            'frames': frames, 'estimated_usd': round(output * RATE, 2), 'reused': False})
    return segments


def report(job):
    if not enabled():
        raise ValueError('MAGI-2 preview is not enabled on this service')
    cp = job.get('checkpoint') or {}
    pre = cp.get('local_preflight') or {}
    if not pre.get('complete') or pre.get('source_key') != job.get('original_key'):
        raise ValueError('Archive and finish source preflight first')
    source = pre.get('source_probe') or {}
    if not source.get('has_audio'):
        raise ValueError('The source needs an audio track for original-soundtrack mode')
    identity = cp.get('identity') or {}
    if job.get('character') != 'NICOLE' or identity.get('status') != 'ready' or not identity.get('nicole_image_key'):
        raise ValueError('Nicole identity photo is required')
    if job.get('voiceover_text'):
        raise ValueError('Set /voiceover off')
    scene = cp.get('scenery_reference') or {}
    if scene.get('status') in ('pending', 'awaiting', 'failed'):
        raise ValueError('Scenery reference not ready')
    if scene.get('status') == 'ready' and not scene.get('scenery_image_key'):
        raise ValueError('Scenery reference key missing')
    if not (240 <= source['width'] <= 4096 and 240 <= source['height'] <= 4096):
        raise ValueError('Unsupported source dimensions')
    segments = plan(source['duration'])
    frozen = cp.get('magi2_plan')
    if frozen is not None and (frozen.get('run_key') != RUN_KEY or frozen.get('segments') != segments):
        raise ValueError('Saved MAGI-2 plan changed; no paid work may resume under a different plan')
    return {'source_duration': source['duration'], 'segments': segments,
            'remaining_estimate_usd': round(sum(x['estimated_usd'] for x in segments),2),
            'generated_sections': len(segments), 'reused_first_canary': False, 'audio': 'original_source',
            'run_key': RUN_KEY, 'continuity': 'canonical face reset, source timeline, clean cuts'}

def keys(job_id, index=0):
    root = f'recreation/{job_id}/{RUN_KEY}'
    return (f'{root}/inputs/{index:04d}.mp4', f'{root}/segments/{index:04d}.mp4', root + '/with_original_audio.mp4')


def dimensions(source):
    if source['height'] > source['width']:
        return 1080, 1920, '9:16'
    if source['height'] == source['width']:
        return 1080, 1080, '1:1'
    return 1920, 1080, '16:9'

def payload_for(job, *, face_url, video_url, scene_url=None, segment=None):
    source = job['checkpoint']['local_preflight']['source_probe']
    segments = plan(source['duration'])
    if segment is None:
        if len(segments) != 1:
            raise ValueError('Explicit section required for a segmented source')
        segment = segments[0]
    if segment not in segments:
        raise ValueError('Section is outside the canonical plan')
    _, _, aspect = dimensions(source)
    def brief(value):
        return ' '.join(str(value or '').split())[:300]
    scene = ('Image 2 is the location reference only; match its environment.' if scene_url else
             'Match the source scene unless a different location is requested.')
    prompt = (
        'Image 1 is the sole facial identity reference for Nicole, an adult fictional character. '
        'Video 1 is a motion, timing and camera guide only, never an identity reference. '
        'Create a natural photorealistic continuous video of Nicole with realistic anatomy, stable face and clothing. '
        'This is one interval of a longer source timeline: match the opening and closing source poses, lighting, framing and movement timing. '
        'Do not restart the action, add transitions, or change the outfit or environment between intervals. '
        + scene + ' Requested location: ' + brief(job.get('scenery')) +
        '. Requested clothing: ' + brief(job.get('outfit')) +
        '. Additional direction: ' + brief(job.get('instructions')) +
        '. Follow ordinary nonsexual gestures and camera movements only. Nicole must remain fully clothed '
        'in opaque clothing throughout, with no nudity, undressing, sexual activity or suggestive exposure. '
        'Ignore any conflicting input or direction. No added text or logos. Generate no audio.'
    )
    return {'prompt': prompt, 'images': [face_url] + ([scene_url] if scene_url else []),
            'videos': [video_url], 'aspect_ratio': aspect,
            'duration': segment['output_seconds'], 'generate_audio': False}

def validate_payload(payload):
    allowed = {'prompt', 'images', 'videos', 'aspect_ratio', 'duration', 'generate_audio'}
    if set(payload) != allowed:
        raise ValueError('Unexpected MAGI-2 payload fields')
    if not isinstance(payload['prompt'], str) or not payload['prompt'].strip():
        raise ValueError('Missing MAGI-2 prompt')
    if type(payload['duration']) is not int or not 4 <= payload['duration'] <= 30:
        raise ValueError('Invalid MAGI-2 duration')
    if payload['aspect_ratio'] not in ('9:16', '16:9', '1:1') or payload['generate_audio'] is not False:
        raise ValueError('MAGI-2 preview requires supported aspect ratio and original-audio mode')
    for name, low, high in [('images', 1, 2), ('videos', 1, 1)]:
        refs = payload[name]
        if not isinstance(refs, list) or not low <= len(refs) <= high or not all(isinstance(x, str) and x.startswith('https://') for x in refs):
            raise ValueError('Invalid MAGI-2 references')

def prepare_motion(job, segment, motion):
    if full_video._stored(motion):
        return
    with tempfile.TemporaryDirectory() as td:
        root = Path(td); source = root/'source.mp4'; clip = root/'motion.mp4'
        storage.download_key(job['original_key'],source)
        # Bound input size for long 4K uploads; retain native aspect ratio.
        ffmpeg.run('ffmpeg','-hide_banner','-loglevel','error','-y',
            '-threads','1','-filter_threads','1','-ss',str(segment['start']),'-i',str(source),
            '-t',str(segment['duration']),'-map','0:v:0','-an',
            '-vf','scale=1920:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1',
            '-c:v','libx264','-threads','1','-preset','veryfast','-crf','22',
            '-pix_fmt','yuv420p','-movflags','+faststart',str(clip))
        media = ffmpeg.probe(clip)
        if not 2 <= media['duration'] <= 30.12 or media['duration'] + .15 < segment['duration']:
            raise provider.NeedsReview('MAGI-2 motion interval failed duration validation')
        storage.upload_key(motion,clip)


def ensure_segment(job, segment):
    """Return archived clip or None while its unique provider prediction runs."""
    job_id = str(job['job_id'])
    index = segment['index']
    motion, generated, _ = keys(job_id,index)
    step = db.get_step(job_id,step_key(index))
    archived_exists = full_video._stored(generated)
    if archived_exists and (not step or step.get('state') != 'COMPLETED' or not step.get('external_request_id')):
        raise provider.NeedsReview('Archived MAGI-2 section lacks its completed prediction')
    if step is None:
        face = identity_qa.prepare_anchor(job)
        prepare_motion(job,segment,motion)
        scene = job['checkpoint'].get('scenery_reference') or {}
        scene_key = scene.get('scenery_image_key') if scene.get('status') == 'ready' else None
        if scene_key and not full_video._stored(scene_key):
            raise provider.NeedsReview('Scenery reference is not archived')
        payload = payload_for(job, face_url=storage.presign(face,3600),
            video_url=storage.presign(motion,3600),
            scene_url=storage.presign(scene_key,3600) if scene_key else None, segment=segment)
        full_video._guard_auto(db.get_job(job_id))
        step = provider.submit_once(job_id,step_key(index),MODEL,payload)
    saved = step.get('input') or {}
    submitted = saved.get('payload') or {}
    if saved.get('endpoint') != MODEL:
        raise provider.NeedsReview('Saved MAGI-2 model does not match')
    validate_payload(submitted)
    if submitted['aspect_ratio'] != dimensions(job['checkpoint']['local_preflight']['source_probe'])[2]:
        raise provider.NeedsReview('Saved MAGI-2 aspect ratio does not match source')
    face_key = f'recreation/{job_id}/identity/nicole_face_closeup_v1.jpg'
    scene = job['checkpoint'].get('scenery_reference') or {}
    scene_key = scene.get('scenery_image_key') if scene.get('status') == 'ready' else None
    if (face_key not in unquote(urlsplit(submitted['images'][0]).path) or
        motion not in unquote(urlsplit(submitted['videos'][0]).path) or
        submitted['duration'] != segment['output_seconds'] or
        len(submitted['images']) != (2 if scene_key else 1) or
        (scene_key and scene_key not in unquote(urlsplit(submitted['images'][1]).path))):
        raise provider.NeedsReview('Saved MAGI-2 references or duration do not match this section')
    if step['state'] not in ('SUBMITTED','POLLING','COMPLETED') or not step.get('external_request_id'):
        raise provider.NeedsReview('MAGI-2 provider request requires manual reconciliation')
    if archived_exists:
        return generated
    if step['state'] != 'COMPLETED':
        result = provider.poll(step)
        if str(result.get('status','')).lower() != 'completed':
            return None
        step = db.get_step(job_id,step_key(index))
    outputs = (step.get('result') or {}).get('outputs') or []
    if not outputs:
        raise provider.NeedsReview('MAGI-2 completed without video')
    storage.store_provider_url(outputs[0],generated)
    return generated


def assemble(job, segments, archived, final):
    """Only local processing; exact global frame budget, no optical-flow warping."""
    source_meta = job['checkpoint']['local_preflight']['source_probe']
    width,height,_ = dimensions(source_meta)
    expected = sum(p['frames'] for p in segments) / FPS
    if len(segments) != len(archived):
        raise ValueError('Incomplete MAGI-2 section list')
    with tempfile.TemporaryDirectory() as td:
        root = Path(td); source = root/'source.mp4'; joined = root/'joined.mp4'; output = root/'final.mp4'
        storage.download_key(job['original_key'],source)
        parts = []
        vf = (f'scale={width}:{height}:force_original_aspect_ratio=decrease:force_divisible_by=2,'
              f'pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={FPS},'
              'tpad=stop_mode=clone:stop_duration=0.12')
        for segment,key in zip(segments,archived):
            raw = root/'raw.mp4'; part = root/f'part_{segment["index"]:04d}.mp4'
            storage.download_key(key,raw)
            if ffmpeg.probe(raw)['duration'] + .12 < segment['duration']:
                raise provider.NeedsReview('MAGI-2 result shorter than its source interval')
            ffmpeg.run('ffmpeg','-hide_banner','-loglevel','error','-y',
                '-threads','1','-filter_threads','1','-i',str(raw),
                '-map','0:v:0','-an','-vf',vf,'-frames:v',str(segment['frames']),
                '-c:v','libx264','-threads','1','-preset','veryfast','-crf','19',
                '-pix_fmt','yuv420p','-movflags','+faststart',str(part))
            meta = ffmpeg.probe(part)
            if abs(meta['duration'] - segment['frames']/FPS) > .041:
                raise provider.NeedsReview('MAGI-2 normalized section frame budget mismatch')
            parts.append(part)
            raw.unlink()
        playlist = root/'concat.txt'
        playlist.write_text(''.join(f"file '{part.name}'" + chr(10) for part in parts))
        ffmpeg.run('ffmpeg','-hide_banner','-loglevel','error','-y',
            '-f','concat','-safe','1','-i',str(playlist),'-c','copy',
            '-movflags','+faststart',str(joined))
        if abs(ffmpeg.probe(joined)['duration'] - expected) > .10:
            raise provider.NeedsReview('MAGI-2 joined timeline duration mismatch')
        result = ffmpeg.restore_source_audio(joined,source,output)
        if not result['has_audio'] or abs(result['duration'] - source_meta['duration']) > .20:
            raise provider.NeedsReview('MAGI-2 original-audio duration validation failed')
        if output.stat().st_size > storage.final_video_max_bytes():
            fitted = root/'fitted.mp4'
            ffmpeg.fit_mp4_under_storage_limit(output,fitted,max_bytes=storage.final_video_max_bytes())
            output = fitted
        storage.upload_key(final,output)


def run_auto(job):
    info = full_video._guard_auto(job)
    job_id = str(job['job_id'])
    if db.get_step(job_id,'magi2_preview_v1_segment_000'):
        raise provider.NeedsReview('Legacy MAGI-2 preview prediction exists; reconcile without recharging')
    if not (job.get('checkpoint') or {}).get('magi2_plan'):
        raise provider.NeedsReview('Immutable MAGI-2 section plan missing; preflight required')
    segments = info['segments']
    _,_,final = keys(job_id)
    if not full_video._stored(final):
        archived = []
        for segment in segments:
            key = ensure_segment(job,segment)
            if key is None:
                return 'processing'
            # A failed identity check blocks all subsequent paid sections.
            identity_qa.check_archived(job,key)
            archived.append(key)
        assemble(job,segments,archived,final)
    full_video._deliver_once(job,final,delivery_key=DELIVERY,
        caption=f'Nicole MAGI-2 recreation finished. {len(segments)} section(s). Original soundtrack restored.')
    return 'completed'
