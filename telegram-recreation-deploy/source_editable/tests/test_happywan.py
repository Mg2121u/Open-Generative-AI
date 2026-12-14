from recreation import happywan
import pytest

@pytest.mark.parametrize("duration,count", [(2,1),(19.633,3),(40,5),(40.1,6),(81.3,11)])
def test_plan(duration,count):
    plan=happywan.plan(duration)
    assert len(plan)==count
    assert abs(sum(x['duration'] for x in plan)-duration)<0.002
    assert all(2 <= x['duration'] <= 8 and not x['reused'] for x in plan)
    assert abs(sum(x['frames'] for x in plan)/happywan.FPS-duration)<0.041

def test_legacy_plan_preserved_for_review():
    assert len(happywan.plan(19.633,run_key=happywan.LEGACY_RUN_KEY)) == 1
    assert 'happywan_edit_v1' in happywan.keys('job',run_key=happywan.LEGACY_RUN_KEY)[1]

def test_payload_schema():
    job={'checkpoint':{'local_preflight':{'source_probe':{'width':512,'height':910,'duration':19.633}}}}
    refs=['https://example.com/identity.jpg','https://example.com/face.jpg']
    p=happywan.payload_for(job,identity_url=refs[0],face_url=refs[1],video_url='https://example.com/input.mp4',segment=happywan.plan(19.633)[0])
    happywan.validate_payload(p)
    assert p['resolution']=='480p' and p['generate_audio'] is False
    assert set(p)=={'video','reference_images','resolution','prompt','generate_audio'}
    assert p['reference_images']==refs
    assert 'principal female performer' in p['prompt']
    for bad in [dict(p,duration=20),dict(p,reference_images=[]),dict(p,reference_images=refs[:1]),dict(p,reference_images=[refs[0],refs[0]])]:
        with pytest.raises(ValueError):
            happywan.validate_payload(bad)
    assert happywan.MODEL=='alibaba/happywan/video-edit'
    assert happywan.step_key(0).startswith('happywan_identity_v2_')
