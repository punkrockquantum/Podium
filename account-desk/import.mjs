import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { simpleParser } from 'mailparser';
import { convert } from 'html-to-text';

export const MAX_FILE = 1024 * 1024;
export const MAX_TEXT = 128 * 1024;
export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Work on text only. Never render the source document, follow links, load images,
// fetch attachments, or run the JavaScript in an exported dashboard.
function plainHtml(html) {
  return convert(html, {
    wordwrap: false,
    limits: { maxInputLength: MAX_FILE, maxDepth: 100 },
    formatters: {
      tableCell: (element, walk, builder) => {
        walk(element.children, builder);
        builder.addInline(' | ');
      },
    },
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      ...['img', 'head', 'script', 'style', 'svg', 'iframe', 'object', 'template', 'noscript'].map(selector => ({ selector, format: 'skip' })),
      { selector: 'table', format: 'block' },
      { selector: 'tr', format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
      { selector: 'td', format: 'tableCell' }, { selector: 'th', format: 'tableCell' },
    ],
  });
}

function decode(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw new InputError('Save text and HTML files as UTF-8 before importing.'); }
}

export async function previewFile(name, bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new InputError('Choose a non-empty file.');
  if (bytes.length > MAX_FILE) throw new InputError('Choose a file of 1 MiB or less.', 413);
  if (typeof name !== 'string' || Buffer.byteLength(name) > 400 || /[/\\\u0000-\u001f]/u.test(name)) {
    throw new InputError('Invalid file name.');
  }
  const ext = extname(name).toLowerCase();
  let text, title = name, type = 'note', date = null, externalId;
  if (['.md', '.txt'].includes(ext)) text = decode(bytes);
  else if (['.html', '.htm'].includes(ext)) { text = plainHtml(decode(bytes)); type = 'baseline'; }
  else if (ext === '.eml') {
    let mail;
    try { mail = await simpleParser(bytes, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true }); }
    catch { throw new InputError('Could not read this email. Export it as an .eml file and try again.'); }
    text = mail.text?.trim() ? mail.text : plainHtml(mail.html || '');
    title = mail.subject?.trim() || name;
    type = 'email';
    if (mail.date && Number.isFinite(mail.date.getTime())) date = mail.date.toISOString().slice(0, 10);
    externalId = `eml:${createHash('sha256').update(mail.messageId || bytes).digest('hex')}`;
  } else throw new InputError('Choose a .txt, .md, .html, .htm or .eml file.', 415);
  if (!text.trim() || text.includes('\0')) {
    throw new InputError('No readable body text was found. Paste the visible notes or export a text copy.');
  }
  if (Buffer.byteLength(text) > MAX_TEXT) throw new InputError('Extracted text exceeds 128 KiB. Import a shorter excerpt.', 413);
  return { type, title, text, date, ...(externalId ? { externalId } : {}) };
}
