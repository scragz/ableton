"""Check the serialized contract consumed by Max, not only Python/JS truthiness."""
import json
from pathlib import Path
p=json.loads(Path('scripts/build/Materia.maxpat').read_text())['patcher']
boxes={b['box']['id']:b['box'] for b in p['boxes']}
for key in json.loads(Path('scripts/build/schema.json').read_text()):
 value=boxes[key['key']]['saved_attribute_attributes']['valueof']['parameter_initial'][0]
 assert type(value) in (int,float),(key['key'],value)
assert boxes['da_dest']['saved_attribute_attributes']['valueof']['parameter_initial']==[0]
assert boxes['db_dest']['saved_attribute_attributes']['valueof']['parameter_initial']==[1]
# Action buttons are toggles (Live's theme never lights a momentary live.text), so every click emits
# once (0 or 1) into a `t b`; the same bang starts `delay 120` -> `set 0`, which unlights the button.
actions=[k for k in boxes if 'flash_'+k in boxes]
assert len(actions)==17,actions
for key,b in boxes.items():
 if b.get('maxclass')=='live.text' and b.get('parameter_enable',0)==0: assert b.get('mode')!=0,key+' is momentary and never lights'
def outs(k):return [l['patchline']['destination'][0] for l in p['lines'] if l['patchline']['source']==[k,0]]
for key in actions:
 assert boxes[key]['mode']==1,key
 t=outs(key);assert len(t)==1 and boxes[t[0]]['text']=='t b',key
 assert 'flash_'+key in outs(t[0]),key
 assert outs('flash_'+key)==['unflash_'+key] and boxes['unflash_'+key]['text']=='set 0' and outs('unflash_'+key)==[key],key
print('PASS: numeric serialized defaults, L/R destination defaults, and self-unlighting action buttons')
