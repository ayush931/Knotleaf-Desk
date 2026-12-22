import {test,expect,afterAll} from 'bun:test';
import {Window} from 'happy-dom';
import {editableText,textEdit} from '../lib/editableText.ts';
const browser=new Window();afterAll(()=>browser.close());
test('native editable blocks and BRs retain real newlines but ignore caret placeholders',()=>{
 const root=browser.document.createElement('div');
 for(const [html,expected]of [
  ['<span>First</span><div><span>Second</span></div>','First\nSecond'],
  ['<div>First</div><div>Second</div>','First\nSecond'],
  ['<div>First<br></div><div>Second</div>','First\nSecond'],
  ['<div>First</div><div><br></div><div>Third</div>','First\n\nThird'],
  ['<span>First\n</span><br data-editor-caret="true">','First\n'],
  ['First<br><br>','First\n\n'],['<br>',''],['<div><br></div>',''],
 ]){root.innerHTML=html;expect(editableText(root)).toBe(expected);}
 root.innerHTML='<span>First</span><div>Second</div>';const prefix=browser.document.createRange();prefix.selectNodeContents(root);prefix.setEnd(root.lastChild.firstChild,0);expect(editableText(prefix.cloneContents(),true).length).toBe(6);
});
test('Enter continues and exits lists consistently, and Shift+Enter makes a simple line break',()=>{
 for(const text of ['- First','* First','• First','1. First','[x] First']){const next=textEdit(text,text.length,text.length,'enter');expect(next.text).toBe(text+'\n'+(text.startsWith('1.')?'2. ':text.startsWith('[x]')?'[ ] ':text[0]+' '));expect(next.start).toBe(next.text.length);expect(textEdit(next.text,next.start,next.end,'enter').text).toBe(text+'\n');expect(textEdit(text,text.length,text.length,'enter',true).text).toBe(text+'\n');}
 expect(textEdit('hello world',6,11,'enter')).toEqual({text:'hello \n',start:7,end:7});
});
test('Tab and Shift+Tab affect all selected lines and retain the intended selection',()=>{
 const value='First\nSecond\nThird';const indented=textEdit(value,0,13,'indent');expect(indented).toMatchObject({text:'  First\n  Second\nThird',start:2,end:17});
 expect(textEdit(indented.text,indented.start,indented.end,'outdent')).toMatchObject({text:value,start:0,end:13});
 expect(textEdit('  First',4,4,'outdent')).toMatchObject({text:'First',start:2,end:2});
});

test('auto-list continuation handles markdown checklists, symbol bullets, caret position, and split spacing',()=>{
 for(const [line,expectedNext] of [
  ['- [ ] Task','- [ ] '],
  ['- [x] Done','- [ ] '],
  ['* [X] Done','* [ ] '],
  ['+ Item','+ '],
  ['-- Dash','-- '],
  ['-> Arrow','-> '],
 ]){
  const next=textEdit(line,line.length,line.length,'enter');
  expect(next.text).toBe(line+'\n'+expectedNext);
  expect(textEdit(next.text,next.start,next.end,'enter').text).toBe(line+'\n');
 }
 // Caret inside marker does not delete the marker; caret right after marker splits cleanly.
 expect(textEdit('- hello',1,1,'enter').text).toBe('-\n hello');
 expect(textEdit('- hello',2,2,'enter').text).toBe('- \n- hello');
 expect(textEdit('1. hello',3,3,'enter').text).toBe('1. \n2. hello');
 // Splitting right before a space avoids a double space on the new item.
 expect(textEdit('1. hello world',8,8,'enter')).toMatchObject({text:'1. hello\n2. world',start:12,end:12});
});

test('ordered lists auto-renumber on Enter, nested outdent, Tab, and Shift+Tab',()=>{
 const inserted=textEdit('1. First\n  1. Sub\n2. Second\n3. Third',8,8,'enter');
 expect(inserted.text).toBe('1. First\n2. \n  1. Sub\n3. Second\n4. Third');
 expect(inserted.start).toBe(12);

 // Empty indented ordered item outdents to parent list and continues its numbering, then exits on second Enter.
 const nested='1. First\n  1. Sub\n  2. ';
 const outdented=textEdit(nested,nested.length,nested.length,'enter');
 expect(outdented.text).toBe('1. First\n  1. Sub\n2. ');
 expect(textEdit(outdented.text,outdented.start,outdented.end,'enter').text).toBe('1. First\n  1. Sub\n');

 // Tab on item 2 starts nested list at 1. and renumbers item 3 -> 2.; Shift+Tab restores 1, 2, 3.
 const list='1. First\n2. Second\n3. Third';
 const tabbed=textEdit(list,12,12,'indent');
 expect(tabbed.text).toBe('1. First\n  1. Second\n2. Third');
 expect(tabbed.start).toBe(14);
 const untabbed=textEdit(tabbed.text,tabbed.start,tabbed.end,'outdent');
 expect(untabbed.text).toBe(list);
 expect(untabbed.start).toBe(12);
});

test('parenthesis numbering continues, nests, renumbers and exits like dotted numbering',()=>{
 const at=(text,command='enter',caret=text.length)=>textEdit(text,caret,caret,command);
 expect(at('1) First').text).toBe('1) First\n2) ');
 expect(at('1) First\n2) ').text).toBe('1) First\n');
 expect(at('1) First\n2) Second','enter',8).text).toBe('1) First\n2) \n3) Second');
 expect(at('1) First\n2) Second','indent').text).toBe('1) First\n  1) Second');
 expect(at('1) First\n  1) Sub\n  2) ').text).toBe('1) First\n  1) Sub\n2) ');
 // Ordinary prose that only looks similar is left alone.
 expect(at('(1) First').text).toBe('(1) First\n');expect(at('1)First').text).toBe('1)First\n');
});
