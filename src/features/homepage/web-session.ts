/**
 * web-session.ts
 *
 * 思源内置 <webview>（partition="persist:index-web"）加速内核：
 * 1. 代理同步：思源启动时全局注入了 --no-proxy-server 且仅对 defaultSession 设代理；
 *    本模块通过 @electron/remote 为独立 partition 同步思源固定代理或系统代理（mode: "system"），消除外网与第三方资源卡超时。
 * 2. Session 预热：插件启动阶段提前唤醒 StoragePartition / NetworkContext / 磁盘缓存索引并写入净化 Chrome UA。
 * 3. 连接预热：封装原生 session.preconnect（带 TTL 去重与悬停防抖），在用户点击前提前完成 DNS + TCP + TLS 握手。
 *
 * 注：不通过 DOM 搬迁（moveBefore/appendChild）复用 <webview>，也不跨 @electron/remote 注册 webRequest 回调，
 * 以避免 Electron GuestView 合成层脱离导致的白屏以及同步 IPC 阻塞网络线程。
 */

import { fetchSyncPost, getFrontend } from "siyuan";
import { normalizeExternalUrl } from "./home-actions";

export const INDEX_WEB_PARTITION = "persist:index-web";

const PRECONNECT_TTL_MS = 45_000;
const HOVER_PRECONNECT_DELAY_MS = 70;
const PROXY_SYNC_TIMEOUT_MS = 1_200;

let activeSession: any = null;
let sessionReady = false;
let sessionInitPromise: Promise<void> | null = null;

const preconnectedOriginAt = new Map<string, number>();
let hoverPreconnectTimer: ReturnType<typeof setTimeout> | null = null;

export function supportsInAppWebview(): boolean {
    const fe = getFrontend();
    if (fe !== "desktop" && fe !== "desktop-window") return false;
    return typeof (window as any).require === "function";
}

/** 移除 Electron/SiYuan 特征标识，降低部分站点对内置浏览器登录态的风控拦截 */
export function buildCleanChromeUserAgent(): string {
    return (navigator.userAgent || "")
        .replace(/\s*Electron\/[^\s]+/gi, "")
        .replace(/\s*SiYuan\/[^\s]+/gi, "")
        .trim();
}

function resolveRemoteSession(): any | null {
    if (activeSession) return activeSession;
    if (!supportsInAppWebview()) return null;
    try {
        const remote = (window as any).require("@electron/remote");
        const sess = remote?.session?.fromPartition?.(INDEX_WEB_PARTITION);
        if (sess) {
            activeSession = sess;
            return sess;
        }
    } catch (err) {
        console.warn("[Index:WebSession] 无法通过 @electron/remote 获取 webview Session:", err);
    }
    return null;
}

async function syncProxyFromSiYuan(webSession: any): Promise<void> {
    let proxyConfig: Record<string, string> = { mode: "system" };
    try {
        const res = await fetchSyncPost("/api/system/getNetwork", {});
        const proxy = res?.data?.proxy;
        const scheme = typeof proxy?.scheme === "string" ? proxy.scheme.trim().toLowerCase() : "";
        const host = typeof proxy?.host === "string" ? proxy.host.trim() : "";
        const port = proxy?.port !== undefined && proxy?.port !== null ? String(proxy.port).trim() : "";
        // 仅当用户在思源内显式配置了固定代理服务器时沿用；否则统一走系统代理（无系统代理时自动直连，与 Chrome/Arc 行为一致）
        if (scheme && scheme !== "system" && host && port) {
            proxyConfig = {
                proxyRules: `${scheme}://${host}:${port}`,
                proxyBypassRules: "<local>"
            };
        }
    } catch (err) {
        console.warn("[Index:WebSession] 读取思源网络配置失败，将使用系统代理:", err);
    }

    try {
        await Promise.race([
            Promise.resolve(webSession.setProxy(proxyConfig)),
            new Promise<void>((resolve) => setTimeout(resolve, PROXY_SYNC_TIMEOUT_MS))
        ]);
    } catch (err) {
        console.warn("[Index:WebSession] 设置 webview 代理失败:", err);
    }
}

/** 启动阶段预热独立 Session（同步代理 + 净化 UA + 清除可能残留的旧拦截器） */
export function initWebSessionAcceleration(): void {
    if (!supportsInAppWebview()) return;
    void ensureWebSessionReady();
}

export function ensureWebSessionReady(): Promise<void> {
    if (sessionReady) return Promise.resolve();
    if (sessionInitPromise) return sessionInitPromise;

    sessionInitPromise = (async () => {
        const webSession = resolveRemoteSession();
        if (!webSession) {
            sessionReady = true;
            return;
        }
        // 确保清理上一版热重载可能遗留在主进程 Session 上的 onBeforeRequest 远程回调
        try {
            webSession.webRequest?.onBeforeRequest?.(null);
        } catch {
            // ignore
        }
        const cleanUA = buildCleanChromeUserAgent();
        if (cleanUA && typeof webSession.setUserAgent === "function") {
            try {
                webSession.setUserAgent(cleanUA);
            } catch {
                // ignore
            }
        }
        await syncProxyFromSiYuan(webSession);
        sessionReady = true;
    })();

    return sessionInitPromise;
}

/** 提前对目标源站发起 DNS + TCP + TLS 预连接（45s 内同源自动去重） */
export function preconnectWebUrl(rawUrl: string): void {
    if (!rawUrl || !supportsInAppWebview()) return;
    const normalized = normalizeExternalUrl(rawUrl);
    if (!normalized) return;

    let origin = "";
    try {
        const u = new URL(normalized);
        if (u.protocol !== "http:" && u.protocol !== "https:") return;
        origin = u.origin;
    } catch {
        return;
    }

    const now = Date.now();
    const lastAt = preconnectedOriginAt.get(origin);
    if (lastAt && now - lastAt < PRECONNECT_TTL_MS) return;
    preconnectedOriginAt.set(origin, now);

    if (preconnectedOriginAt.size > 64) {
        const firstKey = preconnectedOriginAt.keys().next().value;
        if (firstKey) preconnectedOriginAt.delete(firstKey);
    }

    const run = () => {
        const webSession = resolveRemoteSession();
        if (!webSession || typeof webSession.preconnect !== "function") return;
        try {
            webSession.preconnect({ url: origin, numSockets: 2 });
        } catch {
            // ignore unsupported origin
        }
    };

    if (sessionReady) {
        run();
    } else {
        void ensureWebSessionReady().then(run);
    }
}

export function preconnectWebUrls(urls: string[], maxCount = 5): void {
    if (!supportsInAppWebview() || urls.length === 0) return;
    let count = 0;
    for (const url of urls) {
        if (count >= maxCount) break;
        if (!url) continue;
        preconnectWebUrl(url);
        count++;
    }
}

export function scheduleHoverPreconnect(rawUrl: string): void {
    cancelHoverPreconnect();
    if (!rawUrl || !supportsInAppWebview()) return;
    hoverPreconnectTimer = setTimeout(() => {
        hoverPreconnectTimer = null;
        preconnectWebUrl(rawUrl);
    }, HOVER_PRECONNECT_DELAY_MS);
}

export function cancelHoverPreconnect(): void {
    if (hoverPreconnectTimer) {
        clearTimeout(hoverPreconnectTimer);
        hoverPreconnectTimer = null;
    }
}

/**
 * 直接在目标容器内挂载全新 <webview>（绝不跨父节点搬迁，保证 Electron GuestView 合成层完整），
 * 同时立刻预连目标源站，并等待 Session 代理同步就绪后发起导航。
 */
export function mountAcceleratedWebview(
    container: HTMLElement,
    targetUrl: string,
    className: string
): { webview: any; startNavigation: () => void } {
    preconnectWebUrl(targetUrl);

    const wv = document.createElement("webview") as any;
    wv.className = className;
    wv.setAttribute("partition", INDEX_WEB_PARTITION);
    wv.setAttribute("allowpopups", "true");
    const cleanUA = buildCleanChromeUserAgent();
    if (cleanUA) wv.setAttribute("useragent", cleanUA);
    container.appendChild(wv);

    return {
        webview: wv,
        startNavigation: () => {
            if (sessionReady) {
                wv.setAttribute("src", targetUrl);
            } else {
                void ensureWebSessionReady().then(() => {
                    if (wv.isConnected) {
                        wv.setAttribute("src", targetUrl);
                    }
                });
            }
        }
    };
}

export function destroyWebSessionAcceleration(): void {
    cancelHoverPreconnect();
    try {
        activeSession?.webRequest?.onBeforeRequest?.(null);
    } catch {
        // ignore
    }
    activeSession = null;
    sessionReady = false;
    sessionInitPromise = null;
    preconnectedOriginAt.clear();
}
