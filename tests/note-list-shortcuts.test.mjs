import { test, expect, beforeAll, afterAll } from 'bun:test';
import { Window } from 'happy-dom';
const browser = new Window(), saved = new Map();
const names = ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'DOMParser', 'getComputedStyle', 'getSelection', 'requestAnimationFrame', 'cancelAnimationFrame', 'innerHeight', 'innerWidth'];
let Editor, richNotesExtensions;
beforeAll(async () => {
  for (const name of names) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    const value = name === 'window' ? browser : browser[name];
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: typeof value === 'function' && /^[a-z]/.test(name) ? value.bind(browser) : value });
  }
  ({ Editor } = await import('@tiptap/core'));
  ({ richNotesExtensions } = await import('../lib/richNotes.ts'));
});
afterAll(() => { for (const [name, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } browser.close(); });

/** Types into a real editor through ProseMirror's text input path, so input rules run. */
function typed(...lines) {
  const editor = new Editor({ element: document.createElement('div'), extensions: richNotesExtensions(), content: '' });
  lines.forEach((line, index) => {
    if (index) editor.commands.splitListItem('taskItem') || editor.commands.splitListItem('listItem') || editor.commands.splitBlock();
    for (const char of line) {
      const { from, to } = editor.state.selection, insert = () => editor.state.tr.insertText(char, from, to);
      if (!editor.view.someProp('handleTextInput', handle => handle(editor.view, from, to, char, insert))) editor.view.dispatch(insert());
    }
  });
  const shape = node => node.type === 'text' ? node.text : ['paragraph', 'listItem', 'taskItem'].includes(node.type)
    ? (node.type === 'taskItem' ? `[${node.attrs.checked ? 'x' : ' '}]` : '') + (node.content || []).map(shape).join('')
    : { [node.type]: (node.content || []).map(shape) };
  const result = editor.getJSON().content.map(shape).filter(Boolean);
  editor.destroy();
  return result;
}

test('typing 1), a bullet symbol or a bulleted checkbox starts the matching list in Notes', () => {
  expect(typed('1) one', 'two')).toEqual([{ orderedList: ['one', 'two'] }]);
  expect(typed('• one', 'two')).toEqual([{ bulletList: ['one', 'two'] }]);
  expect(typed('- [ ] one', 'two')).toEqual([{ taskList: ['[ ]one', '[ ]two'] }]);
  expect(typed('- [x] done')).toEqual([{ taskList: ['[x]done'] }]);
  expect(typed('(1) one')).toEqual(['(1) one']);
});

test('a checkbox typed on a later bullet leaves the earlier bullets unchanged', () => {
  expect(typed('- one', '[ ] two')).toEqual([{ bulletList: ['one'] }, { taskList: ['[ ]two'] }]);
  expect(typed('- one', '[x] two', 'three')).toEqual([{ bulletList: ['one'] }, { taskList: ['[x]two', '[ ]three'] }]);
});
