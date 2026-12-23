import assert from 'node:assert/strict';
import {TexSourceEditor} from './web/js/editor.js';
import {scheduleMathHydration} from './web/js/tex-parser.js';

// Minimal DOM stand-ins count actual row inserts, removals and class writes.
const rows = [];
let inserts = 0, toggles = 0;
const gutter = {
  children: rows,
  get childElementCount() {return rows.length},
  get lastElementChild() {return rows.at(-1)},
  insertAdjacentHTML(where, html) {
    assert.equal(where, 'beforeend');
    for (const match of html.matchAll(/data-line="(\d+)"/g)) {
      assert.equal(+match[1], rows.length + 1);
      inserts++;
      rows.push({style:{}, remove:()=>rows.pop(), classList:{toggle:()=>toggles++}});
    }
  }
};
const editor = Object.assign(Object.create(TexSourceEditor.prototype), {
  container: {closest:()=>null, offsetParent:{}}, gutter,
  textarea: {value:'文😀\n\nABC\n',clientWidth:500,scrollTop:0},
  annotatedLines:new Set(), _measuredByKey:new Map(),
  _getMonoMetrics:()=>({charW:8,padInline:10,lineHeight:20})
});
function checkPositions() {
  const text = editor.textarea.value;
  for(let i=0;i<=text.length;i++){
    const lines=text.slice(0,i).split('\n');
    assert.deepEqual(editor.locationAt(i),{line:lines.length,col:lines.at(-1).length+1});
  }
}
checkPositions();
editor._renderGutter();
checkPositions();
editor.textarea.value='a\n'+editor.textarea.value;
checkPositions();
editor._renderGutter();
assert.equal(inserts,5);
editor.annotatedLines=new Set([2]);
editor._renderGutter();
assert.equal(toggles,1);
editor.textarea.value='short';
editor._renderGutter();
assert.equal(rows.length,1);
checkPositions();

const text = 'short source line\n'.repeat(20000);
editor.textarea.value=text;
editor._renderGutter();
const added=inserts;
editor.textarea.value+='\n';
editor._renderGutter();
assert.equal(inserts-added,1);
const pos=text.length-3;
function bench(fn){
  const t=performance.now();
  for(let i=0;i<100;i++) assert.equal(fn(pos-i%10),20000);
  return (performance.now()-t).toFixed(2);
}
console.log('100 cursor lookups, 20k lines (ms)',{
  split:bench(p=>text.slice(0,p).split('\n').length),
  indexed:bench(p=>editor.locationAt(p).line)
});

// A synthetic clock makes a dense paragraph span several rendering slices.
let now=0, observe, timer;
const rendered=[];
globalThis.performance={now:()=>now};
globalThis.window={katex:{renderToString(src){now+=3; rendered.push(src); return src}}};
globalThis.document={body:{classList:{contains:()=>false}}};
globalThis.setTimeout=fn=>{timer=fn;return 1};
globalThis.clearTimeout=()=>{timer=null};
globalThis.IntersectionObserver=class {
  constructor(fn){observe=fn}
  observe(){} unobserve(){} disconnect(){}
};
const reader={querySelectorAll:()=>nodes};
const blocks=[0,1].map(()=>({parentElement:reader,isConnected:true}));
const nodes=Array.from({length:12},(_,i)=>({
  parentElement:blocks[+(i>=6)],isConnected:true,dataset:{katexSrc:String(i)}
}));
const cancel=scheduleMathHydration({},reader,{});
observe([{isIntersecting:true,target:blocks[1]}]);
assert.deepEqual(rendered,['6','7']);
nodes[8].isConnected=false;
for(let i=0;timer && i<20;i++){const run=timer;timer=null;run()}
assert.deepEqual(rendered,'6 7 9 10 11 0 1 2 3 4 5'.split(' '));
cancel();
const stop=scheduleMathHydration({},reader,{});
stop();
assert.equal(timer,null);
console.log('PASS: cursor, gutter, viewport math priority, sliced rendering and cancellation');
