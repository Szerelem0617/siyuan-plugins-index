/**
 * omni-dictation.ts
 * 全能搜索框系统语音听写控制器（macOS 原生听写浮窗 / Windows Win+H 引导 / 浏览器 SpeechRecognition）。
 */

import { showMessage } from "siyuan";
import { ht, isZhLocale } from "./home-ui";

export interface OmniDictationCallbacks {
    focusInput: () => void;
    getQuery: () => string;
    setQuery: (next: string) => void;
    onListeningChange: (listening: boolean) => void;
}

export class OmniDictationController {
    private listening = false;
    private recognition: { stop: () => void; abort: () => void } | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(
        private readonly isMac: boolean,
        private readonly isWin: boolean,
        private readonly cb: OmniDictationCallbacks
    ) {}

    public stop(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.recognition) {
            try { this.recognition.stop(); } catch { /* ignore */ }
            this.recognition = null;
        }
        if (this.listening) {
            this.listening = false;
            this.cb.onListeningChange(false);
        }
    }

    public trigger(): void {
        this.cb.focusInput();
        if (this.listening) {
            this.stop();
            return;
        }

        const nodeRequire = (window as unknown as { require?: (id: string) => unknown }).require;
        if (typeof nodeRequire === "function") {
            if (this.isMac) {
                if (this.timer) clearTimeout(this.timer);
                this.timer = setTimeout(() => {
                    this.timer = null;
                    this.cb.focusInput();
                    try {
                        const remote = nodeRequire("@electron/remote") as {
                            getCurrentWebContents?: () => { focus?: () => void };
                            Menu?: { sendActionToFirstResponder?: (action: string) => void };
                        };
                        remote?.getCurrentWebContents?.()?.focus?.();
                        this.cb.focusInput();
                        if (typeof remote?.Menu?.sendActionToFirstResponder === "function") {
                            remote.Menu.sendActionToFirstResponder("startDictation:");
                            return;
                        }
                    } catch {
                        // remote unavailable
                    }
                    showMessage(ht("已聚焦输入框，请双击 Fn 或按听写键开始 macOS 听写", "Input focused — double-tap Fn to start macOS Dictation"), 2600, "info");
                }, 80);
                return;
            }
            if (this.isWin) {
                showMessage(ht("已聚焦输入框，请按 Win + H 启动 Windows 语音听写", "Input focused — press Win + H for Windows Voice Typing"), 2600, "info");
                return;
            }
        }

        const win = window as unknown as {
            SpeechRecognition?: new () => any;
            webkitSpeechRecognition?: new () => any;
        };
        const RecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
        if (!RecognitionCtor) {
            showMessage(ht("当前环境请使用系统听写快捷键（macOS 双击 Fn / Windows 按 Win+H）", "Use system dictation (macOS Fn×2 / Windows Win+H)"), 2600, "info");
            return;
        }

        const rec = new RecognitionCtor();
        rec.lang = isZhLocale() ? "zh-CN" : "en-US";
        rec.interimResults = true;
        rec.continuous = false;
        const basePrefix = this.cb.getQuery().trim() ? `${this.cb.getQuery().trim()} ` : "";

        rec.onstart = () => {
            this.listening = true;
            this.cb.onListeningChange(true);
        };
        rec.onresult = (ev: any) => {
            let transcript = "";
            for (let i = 0; i < ev.results.length; i++) {
                transcript += ev.results[i][0].transcript;
            }
            this.cb.setQuery(`${basePrefix}${transcript}`);
        };
        rec.onerror = (ev: any) => {
            this.listening = false;
            this.recognition = null;
            this.cb.onListeningChange(false);
            showMessage(
                ht(`语音听写失败（${ev?.error || "未知错误"}），也可使用系统听写`, `Voice dictation error (${ev?.error || "unknown"})`),
                2600,
                "error"
            );
        };
        rec.onend = () => {
            this.listening = false;
            this.recognition = null;
            this.cb.onListeningChange(false);
        };

        this.recognition = rec;
        try {
            rec.start();
        } catch {
            this.stop();
        }
    }
}
