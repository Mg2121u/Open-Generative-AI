import pytest
from recreation import magi2, provider, full_video

def job(duration=9.93):
    return {'job_id':'test-job','character':'NICOLE','model':'magi-2','original_key':'source',
            'checkpoint':{'local_preflight':{'complete':True,'source_key':'source',
                'source_probe':{'duration':duration,'width':1080,'height':1920,'has_audio':True}},
                'identity':{'status':'ready','nicole_image_key':'identity.jpg'}}}

@pytest.mark.parametrize('duration,seconds,cost',[(4,4,.32),(9.93,10,.80),(30,30,2.40)])
def test_magi_duration_and_price(duration,seconds,cost):
    p=magi2.plan(duration)
    assert p['output_seconds']==seconds
    assert p['estimated_usd']==cost

@pytest.mark.parametrize('duration',[0,3.99,30.01,float('inf'),float('nan')])
def test_magi_reject_unsupported_duration(duration):
    with pytest.raises(ValueError):
        magi2.plan(duration)

def test_report_dispatch_and_flag(monkeypatch):
    monkeypatch.delenv('RECREATION_MAGI2_ENABLED',raising=False)
    with pytest.raises(ValueError,match='not enabled'):
        full_video.report(job())
    monkeypatch.setenv('RECREATION_MAGI2_ENABLED','true')
    report=full_video.report(job())
    assert report['remaining_estimate_usd']==.80
    assert len(report['segments'])==1
    assert report['audio']=='original_source'

def test_exact_schema_and_safe_prompt():
    payload=magi2.payload_for(job(),face_url='https://example.test/face.jpg',
                              video_url='https://example.test/source.mp4')
    magi2.validate_payload(payload)
    assert set(payload)=={'prompt','images','videos','aspect_ratio','duration','generate_audio'}
    assert payload['duration']==10
    assert payload['aspect_ratio']=='9:16'
    assert payload['generate_audio'] is False
    assert 'fully clothed' in payload['prompt']
    assert 'resolution' not in payload and 'seed' not in payload
    with pytest.raises(ValueError):
        magi2.validate_payload(dict(payload,resolution='480p'))

def test_disabled_provider_does_not_reserve_or_submit(monkeypatch):
    monkeypatch.setenv('ENABLE_PAID_GENERATION','true')
    monkeypatch.delenv('RECREATION_MAGI2_ENABLED',raising=False)
    monkeypatch.setattr(provider.db,'get_step',lambda *a:None)
    def forbidden(*a,**k):
        pytest.fail('Disabled model must not reserve or submit a request')
    monkeypatch.setattr(provider.db,'prepare_external',forbidden)
    monkeypatch.setattr(provider.requests,'post',forbidden)
    payload=magi2.payload_for(job(),face_url='https://example.test/face.jpg',
                              video_url='https://example.test/source.mp4')
    with pytest.raises(ValueError,match='disabled'):
        provider.submit_once('test',magi2.STEP,magi2.MODEL,payload)

def test_magi_isolated_archive_paths():
    assert all('/magi2_preview_v1/' in k for k in magi2.keys('job'))
    assert magi2.STEP != full_video.step_key(0)
