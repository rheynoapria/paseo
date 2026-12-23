import React from "react";
import { cleanup, render } from "@testing-library/react";
import { Dimensions } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import type { MessagePayload, TextReplacement } from "@/composer/types";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ToastProvider } from "@/contexts/toast-context";
import {
  PointerCapabilitiesProvider,
  type PointerCapabilitiesSource,
} from "@/hooks/pointer-capabilities";
import type { SendShortcut } from "@/hooks/use-settings";
import { HardwareKeyboardPresenceProvider, type HardwareKeyboardPresenceSource } from "@/keyboard";
import { createHardwareKeyboardPresence } from "@/keyboard/internal/hardware-presence";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { MessageInput } from "./input";

vi.stubGlobal("React", React);

const FINE_POINTER_SNAPSHOT = { finePointer: true, touchScreen: false };
const COARSE_POINTER_SNAPSHOT = { finePointer: false, touchScreen: true };

const FINE_POINTER_SOURCE: PointerCapabilitiesSource = {
  getSnapshot: () => FINE_POINTER_SNAPSHOT,
  subscribe: () => () => {},
  hasTouchPrimaryPointer: () => false,
};

const COARSE_POINTER_SOURCE: PointerCapabilitiesSource = {
  getSnapshot: () => COARSE_POINTER_SNAPSHOT,
  subscribe: () => () => {},
  hasTouchPrimaryPointer: () => true,
};

const NO_HARDWARE_KEYBOARD: HardwareKeyboardPresenceSource = createHardwareKeyboardPresence({
  read: () => false,
  watch: () => () => {},
});

const EMPTY_REPLACEMENT: TextReplacement = {
  kind: "initial",
  key: "initial:0",
  text: "",
};

const EMPTY_ATTACHMENTS: [] = [];
const EMPTY_MENU_ITEMS: [] = [];

function renderComposer(options: {
  sendShortcut?: SendShortcut;
  pointer?: PointerCapabilitiesSource;
  hardwareKeyboard?: HardwareKeyboardPresenceSource;
  onSubmit: (payload: MessagePayload) => void;
}) {
  const Harness = () => {
    const [value, setValue] = React.useState("");
    const handleSubmit = React.useCallback((payload: MessagePayload) => {
      options.onSubmit(payload);
      setValue("");
    }, []);
    return (
      <CoreRegistriesProvider>
        <ViewportProvider>
          <ToastProvider>
            <PointerCapabilitiesProvider value={options.pointer ?? FINE_POINTER_SOURCE}>
              <ComposerKeyboardScopeProvider isPaneFocused isActiveComposer isCommandCenterTarget>
                <MessageInput
                  value={value}
                  onChangeText={setValue}
                  onSubmit={handleSubmit}
                  attachments={EMPTY_ATTACHMENTS}
                  cwd="/workspace"
                  attachmentMenuItems={EMPTY_MENU_ITEMS}
                  client={null}
                  defaultSendBehavior="interrupt"
                  sendShortcut={options.sendShortcut ?? "enter"}
                  textReplacement={EMPTY_REPLACEMENT}
                />
              </ComposerKeyboardScopeProvider>
            </PointerCapabilitiesProvider>
          </ToastProvider>
        </ViewportProvider>
      </CoreRegistriesProvider>
    );
  };

  const tree = options.hardwareKeyboard ? (
    <HardwareKeyboardPresenceProvider value={options.hardwareKeyboard}>
      <Harness />
    </HardwareKeyboardPresenceProvider>
  ) : (
    <Harness />
  );

  return render(tree);
}

function stubTouchScreen() {
  const original = window.matchMedia.bind(window);
  const coarse: MediaQueryList = Object.assign(new EventTarget(), {
    matches: true,
    media: "(pointer: coarse)",
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
  });
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    query === coarse.media ? coarse : original(query),
  );
}

describe("MessageInput Enter-to-send across compact and desktop/touch capabilities", () => {
  beforeEach(() => {
    delete window.paseoDesktop;
  });

  afterEach(async () => {
    cleanup();
    delete window.paseoDesktop;
    await page.viewport(1280, 800);
  });

  it("submits on Enter and inserts newline on Shift+Enter in a narrow desktop web viewport (520px)", async () => {
    await page.viewport(520, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(520);

    const submitted: MessagePayload[] = [];
    renderComposer({ onSubmit: (payload) => submitted.push(payload) });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "hello compact web");
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expect.element(textbox).toHaveValue("hello compact web\n");
    expect(submitted).toEqual([]);

    await userEvent.type(textbox, "second line");
    await userEvent.keyboard("{Enter}");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toBe("hello compact web\nsecond line");
  });

  it("respects mod-enter in a narrow desktop web viewport (520px)", async () => {
    await page.viewport(520, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(520);

    const submitted: MessagePayload[] = [];
    renderComposer({ sendShortcut: "mod-enter", onSubmit: (payload) => submitted.push(payload) });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "line 1");
    await userEvent.keyboard("{Enter}");
    await expect.element(textbox).toHaveValue("line 1\n");
    expect(submitted).toEqual([]);

    await userEvent.type(textbox, "line 2");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toBe("line 1\nline 2");
  });

  it("inserts newline on Enter without submitting in a narrow touch-only mobile web viewport (390px)", async () => {
    await page.viewport(390, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(390);

    const submitted: MessagePayload[] = [];
    renderComposer({
      pointer: COARSE_POINTER_SOURCE,
      hardwareKeyboard: NO_HARDWARE_KEYBOARD,
      onSubmit: (payload) => submitted.push(payload),
    });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "touch draft");
    await userEvent.keyboard("{Enter}");
    await expect.element(textbox).toHaveValue("touch draft\n");
    expect(submitted).toEqual([]);
  });

  describe("on a touch screen with a physical keyboard", () => {
    beforeEach(stubTouchScreen);

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each(["enter", "mod-enter"] as const)(
      "adds a line on Enter and sends on Ctrl+Enter or Cmd+Enter (setting: %s)",
      async (sendShortcut) => {
        const submitted: MessagePayload[] = [];
        renderComposer({
          sendShortcut,
          pointer: COARSE_POINTER_SOURCE,
          hardwareKeyboard: NO_HARDWARE_KEYBOARD,
          onSubmit: (payload) => submitted.push(payload),
        });

        const textbox = page.getByRole("textbox", { name: "Message agent..." });
        await textbox.click();
        await userEvent.type(textbox, "line 1");
        await userEvent.keyboard("{Enter}");
        await userEvent.type(textbox, "line 2");
        await userEvent.keyboard("{Control>}{Shift>}{Enter}{/Shift}{/Control}");
        expect(submitted).toEqual([]);

        await userEvent.keyboard("{Control>}{Enter}{/Control}");
        expect(submitted).toHaveLength(1);
        expect(submitted[0]?.text.trimEnd()).toBe("line 1\nline 2");

        await userEvent.type(textbox, "again");
        await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
        expect(submitted).toHaveLength(2);
        expect(submitted[1]?.text).toContain("again");
      },
    );

    it("sends on Ctrl+Enter while the keyboard is still composing the last word", async () => {
      const submitted: MessagePayload[] = [];
      renderComposer({ onSubmit: (payload) => submitted.push(payload) });

      const textbox = page.getByRole("textbox", { name: "Message agent..." });
      await textbox.click();
      await userEvent.type(textbox, "halo ");
      const input = textbox.element() as HTMLTextAreaElement;
      input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      input.setRangeText("dunia", input.value.length, input.value.length, "end");
      input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(submitted).toHaveLength(1);
      expect(submitted[0]?.text).toBe("halo dunia");
    });
  });

  // Keep this last: getIsElectron() latches true once window.paseoDesktop is observed.
  it("submits on Enter in a narrow Electron window even when pointer/hardware presence reports coarse", async () => {
    window.paseoDesktop = { platform: "linux" };
    await page.viewport(520, 800);
    await expect.poll(() => Dimensions.get("window").width).toBe(520);

    const submitted: MessagePayload[] = [];
    renderComposer({
      pointer: COARSE_POINTER_SOURCE,
      hardwareKeyboard: NO_HARDWARE_KEYBOARD,
      onSubmit: (payload) => submitted.push(payload),
    });

    const textbox = page.getByRole("textbox", { name: "Message agent..." });
    await textbox.click();
    await userEvent.type(textbox, "electron narrow");
    await userEvent.keyboard("{Enter}");
    expect(submitted).toHaveLength(1);
    expect(submitted[0]?.text).toBe("electron narrow");
  });
});
