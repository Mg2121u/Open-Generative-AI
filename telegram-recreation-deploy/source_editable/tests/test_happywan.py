from recreation import happywan
import pytest

@pytest.mark.parametrize("duration,count", [(2,1),(19.633,1),(40,1),(40.1,2),(81.3,3)])
def test_plan(duration,count):
    plan=happywan.plan(duration)
    assert len(plan)==count
    assert abs(sum(x['duration'] for x in plan)-duration)<0.002
    assert all(2 <= x['duration'] <= 40 and not x['reused'] for x in plan)
    assert abs(sum(x['frames'] for x in plan)/happywan.FPS-duration)<0.041

def test_payload_schema():
    job={'checkpoint':{'local_preflight':{'source_probe':{'width':512,'height':910,'duration':19.633}}}}
    p=happywan.payload_for(job,face_url='https://example.com/identity.jpg',video_url='https://example.com/input.mp4')
    happywan.validate_payload(p)
    assert p['resolution']=='480p' and p['generate_audio'] is False
    assert set(p)=={'video','reference_images','resolution','prompt','generate_audio'}
    assert p['video'].endswith('input.mp4')
    with pytest.raises(ValueError):
        happywan.validate_payload(dict(p,duration=20))
    with pytest.raises(ValueError):
        happywan.validate_payload(dict(p,reference_images=[]))
    assert happywan.MODEL=='alibaba/happywan/video-edit'
    assert happywan.step_key(0).startswith('happywan_edit_v1_')
