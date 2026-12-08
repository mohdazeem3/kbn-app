import type { Page } from '@/pages/pageTypes';

export type NavigationShortcutDigit = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

/**
 * Matches user-requested Alt + number shortcuts to the existing sidebar pages.
 * Note: Alt + 0 (Reports) is intentionally omitted because no Reports page/route exists.
 */
export const SHORTCUT_DIGIT_TO_PAGE: Record<NavigationShortcutDigit, Page> = {
  '1': 'dashboard',
  '2': 'receive',
  '3': 'sale',
  '4': 'bills',
  '5': 'credit-bills',
  '6': 'customers',
  '7': 'suppliers',
  '8': 'expenses',
  '9': 'stock',
};

export const PAGE_TO_SHORTCUT_DIGIT: Partial<Record<Page, NavigationShortcutDigit>> = {
  dashboard: '1',
  receive: '2',
  sale: '3',
  bills: '4',
  'credit-bills': '5',
  customers: '6',
  suppliers: '7',
  expenses: '8',
  stock: '9',
};

export function formatShortcutHint(page: Page): string | null {
  const digit = PAGE_TO_SHORTCUT_DIGIT[page];
  return digit ? `Alt + ${digit}` : null;
}

export interface KeyboardEventLike {
  key: string;
  code?: string;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  target?: unknown;
  getModifierState?: (keyArg: string) => boolean;
}

interface ElementLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

const EDITABLE_TAG_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);
const EDITABLE_OR_POPUP_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"], [role="combobox"], [role="listbox"], [role="spinbutton"]';
const BLOCKING_OVERLAY_SELECTOR =
  '[aria-modal="true"], [role="dialog"], [role="alertdialog"], [data-portal-dropdown="true"], [aria-expanded="true"][aria-haspopup="listbox"], [role="listbox"]';

/**
 * Extracts digit '0'..'9' from both main keyboard (`Digit0`..`Digit9`) and
 * numeric keypad (`Numpad0`..`Numpad9`), falling back to `event.key`.
 */
export function resolveShortcutDigit(
  event: Pick<KeyboardEventLike, 'key' | 'code'>
): string | null {
  const code = event.code ?? '';
  const digitMatch = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (digitMatch) {
    return digitMatch[1];
  }
  if (/^[0-9]$/.test(event.key)) {
    return event.key;
  }
  return null;
}

/**
 * Returns true if the event target is an input, textarea, select, contenteditable,
 * or another editable/interactive input widget.
 */
export function isEditableKeyboardTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as ElementLike;

  const tagName = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (EDITABLE_TAG_NAMES.has(tagName)) return true;

  if (el.isContentEditable) return true;

  if (typeof el.getAttribute === 'function') {
    const contentEditable = el.getAttribute('contenteditable');
    if (
      contentEditable === '' ||
      contentEditable === 'true' ||
      contentEditable === 'plaintext-only'
    ) {
      return true;
    }
    const role = el.getAttribute('role');
    if (
      role === 'textbox' ||
      role === 'combobox' ||
      role === 'listbox' ||
      role === 'spinbutton'
    ) {
      return true;
    }
  }

  if (typeof el.closest === 'function') {
    if (el.closest(EDITABLE_OR_POPUP_SELECTOR)) return true;
  }

  return false;
}

export interface OverlayRootLike {
  querySelector: (selector: string) => unknown;
}

/**
 * Returns true when a modal, dialog, SearchSelect dropdown, or blocking overlay is open.
 */
export function hasBlockingOverlayOpen(root?: OverlayRootLike | null): boolean {
  if (!root || typeof root.querySelector !== 'function') return false;
  return Boolean(root.querySelector(BLOCKING_OVERLAY_SELECTOR));
}

export interface EvaluateNavigationShortcutOptions {
  event: KeyboardEventLike;
  isAuthenticated: boolean;
  allowedPages?: ReadonlySet<Page>;
  hasOpenOverlay?: boolean;
  overlayRoot?: OverlayRootLike | null;
}

/**
 * Evaluates a keyboard event against all safety, modifier, overlay, and auth rules.
 * Returns the target `Page` to navigate to, or `null` if the event should be ignored.
 */
export function resolveNavigationShortcutTarget(
  options: EvaluateNavigationShortcutOptions
): Page | null {
  const { event, isAuthenticated, allowedPages, hasOpenOverlay = false, overlayRoot } = options;

  if (!isAuthenticated) return null;
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;

  // Require Alt alone (ignore Ctrl, Shift, Meta, and AltGr)
  if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return null;
  if (typeof event.getModifierState === 'function' && event.getModifierState('AltGraph')) {
    return null;
  }

  if (hasOpenOverlay || hasBlockingOverlayOpen(overlayRoot)) return null;
  if (isEditableKeyboardTarget(event.target)) return null;

  const digit = resolveShortcutDigit(event);
  if (!digit || !(digit in SHORTCUT_DIGIT_TO_PAGE)) return null;

  const targetPage = SHORTCUT_DIGIT_TO_PAGE[digit as NavigationShortcutDigit];
  if (allowedPages && !allowedPages.has(targetPage)) return null;

  return targetPage;
}
