/**
 * ordito testing — userEvent: real DOM events, no shortcuts.
 *
 * Every interaction dispatches actual events through `dispatchEvent` on the
 * element's own window — `click` is a bubbling `MouseEvent`, `type` walks
 * the text one character at a time through the full `keydown` → value →
 * `input` → `keyup` sequence (with `InputEvent` where the window provides
 * it), `select`/`clear` fire the `input`/`change` pair a select or reset
 * produces. Two-way bindings, `on*` listeners and anything else wired to
 * real events are exercised exactly as a browser would exercise them.
 *
 * Methods are SYNCHRONOUS and deterministic: dispatch is synchronous, so
 * after a call returns, every listener has run and every signal write has
 * landed — only scheduler-scheduled effect re-runs are still pending. That
 * is what makes tests like "the DOM is stale until `settle()`" possible:
 *
 * ```ts
 * userEvent.click(button);            // handler ran; signal written
 * assert.equal(output.textContent, "0"); // binding effect not flushed yet
 * await settle();                     // deterministic flush — no sleeps
 * assert.equal(output.textContent, "1");
 * ```
 *
 * Events come from the element's own `ownerDocument.defaultView`, so a
 * test can drive elements from its own jsdom window without touching
 * globals beyond what the `html` runtime needs.
 */

/** The constructor shape every event we dispatch needs. */
type EventCtor = new (type: string, init?: EventInit & Record<string, unknown>) => Event;

/** The minimum an element's window must provide to dispatch events. */
interface EventHost {
  Event: EventCtor;
  MouseEvent: EventCtor;
  KeyboardEvent: EventCtor;
  /** Optional: `input` events fall back to plain `Event` without it. */
  InputEvent?: EventCtor;
}

/** Resolve the element's window; throw a helpful error when there is none. */
function hostOf(el: Element): EventHost {
  const view = el.ownerDocument?.defaultView;
  if (view === null || view === undefined) {
    throw new Error(
      "ordito testing: userEvent needs elements that belong to a document with a window — build them from your jsdom window (see the module docs of src/testing)",
    );
  }
  return view as unknown as EventHost;
}

/** Dispatch one bubbling, cancelable event of the given constructor kind. */
function fire(
  el: Element,
  type: string,
  ctor: EventCtor | undefined,
  init?: EventInit & Record<string, unknown>,
): void {
  const host = hostOf(el);
  const Ctor = ctor ?? host.Event;
  el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, ...init }));
}

/** Narrow to a text control, or explain what was passed instead. */
function textControl(el: Element): HTMLInputElement | HTMLTextAreaElement {
  const tag = el.tagName.toUpperCase();
  if (tag !== "INPUT" && tag !== "TEXTAREA") {
    throw new Error(
      `ordito testing: this interaction needs an <input> or <textarea>, got <${tag.toLowerCase()}>`,
    );
  }
  return el as HTMLInputElement | HTMLTextAreaElement;
}

/** The synchronous, deterministic user-event surface. */
export interface UserEvent {
  /**
   * Dispatch a real bubbling `click` on `el`. For a submit button inside a
   * form this also produces the browser's `submit` event, so whole submit
   * flows run unmodified. Synchronous: listeners have run when it returns.
   */
  click(el: Element): void;
  /**
   * Type `text` into an `<input>`/`<textarea>` one character at a time,
   * dispatching `keydown`, updating the value property, dispatching
   * `input` (the event ordito's two-way bindings listen to) and `keyup`
   * per character. After it returns, the bound signals hold the full text.
   */
  type(el: Element, text: string): void;
  /**
   * Pick `value` in an `<option>` of the `<select>` and fire the `input`
   * + `change` pair a real pick produces. Throws when no option carries
   * that value (a typo in a test fails loudly instead of silently
   * selecting nothing).
   */
  select(el: Element, value: string): void;
  /**
   * Empty an `<input>`/`<textarea>` (`input` + `change`) or a `<select>`
   * (`change`), the way clearing a control does.
   */
  clear(el: Element): void;
}

/**
 * The first-party user-event surface. See the module docs for the
 * per-method event sequences and the synchronous determinism contract.
 */
export const userEvent: UserEvent = {
  click(el: Element): void {
    fire(el, "click", hostOf(el).MouseEvent);
  },

  type(el: Element, text: string): void {
    const control = textControl(el);
    const host = hostOf(el);
    for (const ch of text) {
      fire(el, "keydown", host.KeyboardEvent, { key: ch });
      control.value = `${control.value}${ch}`;
      fire(el, "input", host.InputEvent, { data: ch, inputType: "insertText" });
      fire(el, "keyup", host.KeyboardEvent, { key: ch });
    }
  },

  select(el: Element, value: string): void {
    const host = hostOf(el);
    if (el.tagName.toUpperCase() !== "SELECT") {
      throw new Error(
        `ordito testing: userEvent.select needs a <select>, got <${el.tagName.toLowerCase()}>`,
      );
    }
    const select = el as HTMLSelectElement;
    const known = [...select.options].some((option) => option.value === value);
    if (!known) {
      throw new Error(
        `ordito testing: userEvent.select: the <select> has no <option value="${value}"> (its values are {${[...select.options].map((option) => `"${option.value}"`).join(", ")}})`,
      );
    }
    select.value = value;
    fire(el, "input", host.InputEvent);
    fire(el, "change", host.Event);
  },

  clear(el: Element): void {
    const host = hostOf(el);
    const tag = el.tagName.toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA") {
      const control = textControl(el);
      control.value = "";
      fire(el, "input", host.InputEvent);
      fire(el, "change", host.Event);
    } else if (tag === "SELECT") {
      (el as HTMLSelectElement).value = "";
      fire(el, "change", host.Event);
    } else {
      throw new Error(
        `ordito testing: userEvent.clear needs an <input>, <textarea> or <select>, got <${tag.toLowerCase()}>`,
      );
    }
  },
};