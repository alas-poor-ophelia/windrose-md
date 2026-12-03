import type { Editor } from 'obsidian';

/**
 * Replaces the editor selection with a fenced code block that starts and ends
 * on its own lines: a newline is added before it when text precedes the
 * cursor on its line, and after it when text follows. A fence pasted
 * mid-line renders as inline code instead of a block.
 */
function insertCodeBlockOnOwnLines(editor: Pick<Editor, 'getCursor' | 'getLine' | 'replaceSelection'>, block: string): void {
  const from = editor.getCursor('from');
  const to = editor.getCursor('to');
  const before = editor.getLine(from.line).slice(0, from.ch);
  const after = editor.getLine(to.line).slice(to.ch);
  const prefix = before.trim() === '' ? '' : '\n';
  const suffix = after.trim() === '' ? '' : '\n';
  editor.replaceSelection(prefix + block + suffix);
}

export { insertCodeBlockOnOwnLines };
