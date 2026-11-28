"""Opt-in MAGI-2 recreation preview. Separate provider and archive namespace.

Only owner-authorized, clothed, non-explicit single-clip recreations.
Never changes Wan defaults or reuses Wan paid steps.
"""
import math
import os
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlsplit
from . import db, ffmpeg, storage, provider, full_video, identity_qa

MODEL = 'sand-ai/magi-2/reference-to-video'
STEP = 'magi2_preview_v1_segment_000'
DELIVERY = 'magi2_preview_v1_telegram_delivery'
RATE = 0.08

def enabled():
    return os.getenv('RECREATION_MAGI2_ENABLED', 'false').lower() == 'true'

def plan(duration):
    duration = float(duration)
    if not math.isfinite(duration) or not 4 <= duration <= 30:
        raise ValueError('MAGI-2 preview accepts source videos from 4 to 30 seconds; choose Wan for other durations')
    output = math.ceil(duration)
    return {'index': 0, 'start': 0, 'duration': duration, 'output_seconds': output,
            'estimated_usd': round(output * RATE, 2), 'reused': False}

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
    segment = plan(source['duration'])
    return {'source_duration': source['duration'], 'segments': [segment],
            'remaining_estimate_usd': segment['estimated_usd'], 'generated_sections': 1,
            'reused_first_canary': False, 'audio': 'original_source',
            'run_key': 'magi2_preview_v1', 'continuity': 'single continuous clip'}

def keys(job_id):
    root = f'recreation/{job_id}/magi2_preview_v1'
    return (root + '/motion.mp4', root + '/generated.mp4', root + '/with_original_audio.mp4')

def payload_for(job, *, face_url, video_url, scene_url=None):
    source = job['checkpoint']['local_preflight']['source_probe']
    segment = plan(source['duration'])
    aspect = '9:16' if source['height'] > source['width'] else ('1:1' if source['height'] == source['width'] else '16:9')
    def brief(value):
        return ' '.join(str(value or '').split())[:300]
    scene = ('Image 2 is the location reference only; match its environment.' if scene_url else
             'Match the source scene unless a different location is requested.')
    prompt = (
        'Image 1 is the sole facial identity reference for Nicole, an adult fictional character. '
        'Video 1 is a motion, timing and camera guide only, never an identity reference. '
        'Create a natural photorealistic continuous video of Nicole with realistic anatomy, stable face and clothing. '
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

def run_auto(job):
    # Reuse all existing owner, worker and budget gates.
    info = full_video._guard_auto(job)
    job_id = str(job['job_id'])
    motion, generated, final = keys(job_id)
    segment = info['segments'][0]
    if not full_video._stored(final):
        step = db.get_step(job_id, STEP)
        if not full_video._stored(generated):
            if step is None:
                face = identity_qa.prepare_anchor(job)
                if not full_video._stored(motion):
                    with tempfile.TemporaryDirectory() as td:
                        root = Path(td); source = root / 'source.mp4'; clip = root / 'motion.mp4'
                        storage.download_key(job['original_key'], source)
                        ffmpeg.run('ffmpeg','-hide_banner','-loglevel','error','-y',
                            '-threads','1','-i',str(source),'-t',str(segment['duration']),
                            '-map','0:v:0','-an','-c:v','libx264','-threads','1',
                            '-preset','veryfast','-crf','22','-pix_fmt','yuv420p',
                            '-movflags','+faststart',str(clip))
                        storage.upload_key(motion, clip)
                scene = (job['checkpoint'].get('scenery_reference') or {}).get('scenery_image_key')
                payload = payload_for(job, face_url=storage.presign(face,3600),
                    video_url=storage.presign(motion,3600),
                    scene_url=storage.presign(scene,3600) if scene else None)
                full_video._guard_auto(db.get_job(job_id))
                step = provider.submit_once(job_id, STEP, MODEL, payload)
            saved = step.get('input') or {}
            submitted = saved.get('payload') or {}
            if saved.get('endpoint') != MODEL:
                raise provider.NeedsReview('Saved MAGI-2 model does not match')
            validate_payload(submitted)
            face_key = f'recreation/{job_id}/identity/nicole_face_closeup_v1.jpg'
            if (face_key not in unquote(urlsplit(submitted['images'][0]).path) or
                motion not in unquote(urlsplit(submitted['videos'][0]).path) or
                submitted['duration'] != segment['output_seconds']):
                raise provider.NeedsReview('Saved MAGI-2 references or duration do not match this job')
            if step['state'] not in ('SUBMITTED', 'POLLING', 'COMPLETED'):
                raise provider.NeedsReview('MAGI-2 provider request requires manual reconciliation')
            if step['state'] != 'COMPLETED':
                result = provider.poll(step)
                if str(result.get('status','')).lower() != 'completed':
                    return 'processing'
                step = db.get_step(job_id, STEP)
            outputs = (step.get('result') or {}).get('outputs') or []
            if not outputs:
                raise provider.NeedsReview('MAGI-2 completed without video')
            storage.store_provider_url(outputs[0], generated)
        identity_qa.check_archived(job, generated)
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); source = root/'source.mp4'; raw = root/'raw.mp4'; cut = root/'cut.mp4'; output = root/'final.mp4'
            storage.download_key(job['original_key'], source)
            storage.download_key(generated, raw)
            media = ffmpeg.probe(raw)
            if media['duration'] + .12 < segment['duration']:
                raise provider.NeedsReview('MAGI-2 result shorter than original')
            # Keep native generated resolution, unlike the Wan 480p normalizer.
            ffmpeg.run('ffmpeg','-hide_banner','-loglevel','error','-y',
                '-threads','1','-i',str(raw),'-t',str(segment['duration']),
                '-map','0:v:0','-an','-c:v','libx264','-threads','1',
                '-preset','veryfast','-crf','19','-pix_fmt','yuv420p',
                '-movflags','+faststart',str(cut))
            result = ffmpeg.restore_source_audio(cut, source, output)
            if not result['has_audio'] or abs(result['duration'] - segment['duration']) > .2:
                raise provider.NeedsReview('MAGI-2 original-audio duration validation failed')
            if output.stat().st_size > storage.final_video_max_bytes():
                fitted = root/'fitted.mp4'
                ffmpeg.fit_mp4_under_storage_limit(output,fitted,max_bytes=storage.final_video_max_bytes())
                output = fitted
            storage.upload_key(final,output)
    full_video._deliver_once(job, final, delivery_key=DELIVERY,
        caption='Nicole MAGI-2 recreation finished. Original soundtrack restored.')
    return 'completed'
