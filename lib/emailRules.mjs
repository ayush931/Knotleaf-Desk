// Plain JavaScript so the Node servers, route bundles and browser all apply the same rules.
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/** Plain addresses only: no display names, quoting, comments, routing characters or line breaks. */
const ADDRESS = new RegExp(`^[a-z0-9_+'~=&-]+(?:\\.[a-z0-9_+'~=&-]+)*@(?:${LABEL}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$`, 'i');
/** @param {unknown} value @returns {value is string} */
export function isEmailAddress(value) {
  return typeof value === 'string' && value.length <= 254 && value.lastIndexOf('@') <= 64 && ADDRESS.test(value);
}
const HIDDEN = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
/** Characters that are invisible or reorder text, and could disguise a link. @param {string} text */
export const removeHidden = text => text.replace(HIDDEN, '');
// Mail apps turn plain text into links, including bare domains and look-alike dots.
const SCHEME = /[a-z][a-z0-9+.-]*:\/\/|\b(?:mailto|tel):(?=\S)/giu;
const DOMAIN_DOT = /(?<=[\p{L}\p{N}_-])([.\u3002\uff0e\uff61])(?=[\p{L}]{2})/gu;
const NUMERIC_HOST = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
/** @param {string} text */
export function containsLink(text) {
  const visible = removeHidden(text);
  return visible.search(SCHEME) >= 0 || visible.search(DOMAIN_DOT) >= 0 || NUMERIC_HOST.test(visible);
}
/** Keeps the words but stops mail apps from linking them: "evil.com" becomes "evil. com". @param {string} text */
export function neutralizeLinks(text) {
  let previous;
  do { previous = text; text = text.replace(SCHEME, ''); } while (text !== previous);
  return text.replace(DOMAIN_DOT, '. ').replace(/\b(\d{1,3})\.(?=\d{1,3}\.\d{1,3}\.\d{1,3}\b)/g, '$1. ');
}
