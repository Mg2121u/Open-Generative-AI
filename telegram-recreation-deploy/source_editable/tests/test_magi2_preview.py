import pytest
from recreation import magi2, provider, full_video

def job(duration=9.93):
    return {'job_id':'test-job','character':'NICOLE','model':'magi-2','original_key':'source',
            'checkpoint':{'local_preflight':{'complete':True,'source_key':'source',
                'source_probe':{'duration':duration,'width':1080,'height':1920,'has_audio':True}},
                'identity':{'status':'ready','nicole_image_key':'identity.jpg'}}}

@pytest.mark.parametrize('duration,seconds,cost',[(4,4,.32),(9.93,10,.80),(30,30,2.40)])
def test_magi_duration_and_price(duration,seconds,cost):
    p=magi2.plan(duration)[0]
    assert p['output_seconds']==seconds
    assert p['estimated_usd']==cost

@pytest.mark.parametrize('duration',[0,3.99,7200.01,float('inf'),float('nan'),None])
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
        provider.submit_once('test',magi2.step_key(0),magi2.MODEL,payload)

def test_magi_isolated_archive_paths():
    assert all('/magi2_segmented_v2/' in k for k in magi2.keys('job'))
    assert magi2.step_key(0) != full_video.step_key(0)

@pytest.mark.parametrize('duration,count,billed',[
    (30.01,2,32), (31,2,32), (60,2,60), (61,3,63),
    (90,3,90), (120,4,120), (180,6,180), (301,11,308),
    (7200,240,7200)])
def test_balanced_long_plan(duration,count,billed):
    parts=magi2.plan(duration)
    assert len(parts)==count
    assert sum(p['output_seconds'] for p in parts)==billed
    assert sum(p['frames'] for p in parts)==int(duration*25+.5)
    assert sum(p['duration'] for p in parts)==pytest.approx(duration,abs=.001)
    for i,p in enumerate(parts):
        assert p['index']==i
        assert 4<=p['duration']<=30
        assert 4<=p['output_seconds']<=30
        assert p['estimated_usd']==pytest.approx(p['output_seconds']*.08)
        assert p['start']==pytest.approx(sum(x['duration'] for x in parts[:i]),abs=.001)

def test_frozen_plan_and_full_cost(monkeypatch):
    monkeypatch.setenv('RECREATION_MAGI2_ENABLED','true')
    j=job(61)
    report=magi2.report(j)
    assert report['remaining_estimate_usd']==5.04
    j['checkpoint']['magi2_plan']={'run_key':report['run_key'],'segments':report['segments']}
    assert magi2.report(j)==report
    j['checkpoint']['local_preflight']['source_probe']['duration']=62
    with pytest.raises(ValueError,match='plan changed'):
        magi2.report(j)

def test_segment_specific_payload():
    j=job(61)
    parts=magi2.plan(61)
    with pytest.raises(ValueError,match='Explicit section'):
        magi2.payload_for(j,face_url='https://example.test/face.jpg',video_url='https://example.test/video.mp4')
    for part in parts:
        p=magi2.payload_for(j,face_url='https://example.test/face.jpg',
                            video_url=f'https://example.test/part{part["index"]}.mp4',segment=part)
        magi2.validate_payload(p)
        assert p['duration']==part['output_seconds']
        assert p['images']==['https://example.test/face.jpg']
    assert magi2.step_key(0)!=magi2.step_key(1)
    assert magi2.keys('test',0)[1]!=magi2.keys('test',1)[1]
    assert magi2.keys('test',0)[2]==magi2.keys('test',1)[2]

def test_poll_does_not_submit_again(monkeypatch):
    j=job(61)
    segment=magi2.plan(61)[1]
    motion,generated,_=magi2.keys('test-job',1)
    face='recreation/test-job/identity/nicole_face_closeup_v1.jpg'
    payload=magi2.payload_for(j,face_url='https://example.test/'+face,
        video_url='https://example.test/'+motion,segment=segment)
    saved={'state':'SUBMITTED','external_request_id':'saved-provider-id',
        'input':{'endpoint':magi2.MODEL,'payload':payload}}
    monkeypatch.setattr(magi2.db,'get_step',lambda *a:saved)
    monkeypatch.setattr(magi2.full_video,'_stored',lambda k:False)
    monkeypatch.setattr(magi2.provider,'poll',lambda step:{'status':'processing'})
    def forbidden(*a,**k):
        pytest.fail('Existing prediction must not be submitted again')
    monkeypatch.setattr(magi2.provider,'submit_once',forbidden)
    assert magi2.ensure_segment(j,segment) is None

def test_identity_qa_blocks_later_sections(monkeypatch):
    j=job(61)
    parts=magi2.plan(61)
    j['checkpoint']['magi2_plan']={'run_key':magi2.RUN_KEY,'segments':parts}
    monkeypatch.setattr(magi2.full_video,'_guard_auto',lambda j:{'segments':parts})
    monkeypatch.setattr(magi2.full_video,'_stored',lambda k:False)
    monkeypatch.setattr(magi2.db,'get_step',lambda *a:None)
    seen=[]
    def ensure(j,seg):
        seen.append(seg['index'])
        return magi2.keys(j['job_id'],seg['index'])[1]
    monkeypatch.setattr(magi2,'ensure_segment',ensure)
    def reject(*a,**k):
        raise provider.NeedsReview('identity QA rejected')
    monkeypatch.setattr(magi2.identity_qa,'check_archived',reject)
    with pytest.raises(provider.NeedsReview,match='QA rejected'):
        magi2.run_auto(j)
    assert seen==[0]

def test_completed_sections_resume_without_new_calls(monkeypatch):
    j=job(61)
    parts=magi2.plan(61)
    j['checkpoint']['magi2_plan']={'run_key':magi2.RUN_KEY,'segments':parts}
    monkeypatch.setattr(magi2.full_video,'_guard_auto',lambda j:{'segments':parts})
    monkeypatch.setattr(magi2.full_video,'_stored',lambda k:False)
    monkeypatch.setattr(magi2.db,'get_step',lambda *a:None)
    seen=[]
    def ensure(j,seg):
        seen.append(seg['index'])
        if seg['index']==2:
            return None
        return magi2.keys(j['job_id'],seg['index'])[1]
    monkeypatch.setattr(magi2,'ensure_segment',ensure)
    monkeypatch.setattr(magi2.identity_qa,'check_archived',lambda *a:None)
    def forbidden(*a,**k):
        pytest.fail('Cannot assemble or deliver before all sections complete')
    monkeypatch.setattr(magi2,'assemble',forbidden)
    monkeypatch.setattr(magi2.full_video,'_deliver_once',forbidden)
    assert magi2.run_auto(j)=='processing'
    assert seen==[0,1,2]
