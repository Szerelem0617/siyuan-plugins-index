/**
 * effect/visual-effect.ts
 *
 * Canvas 2D / 60FPS 块级视觉特效引擎（7 种特效共用单一画布与 rAF 生命周期）：
 * fireworks / meteor / neon_scan / bubble / breeze / rain / flame
 */

import type { CommandContext } from "../dispatcher";
import { resolveTargetId, resolveTargetElement } from "../utils/command-helpers";

interface EffectGeo {
    x: number;
    y: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
}

type FrameStepper = (ctx: CanvasRenderingContext2D) => boolean;
type EffectFactory = (geo: EffectGeo) => FrameStepper;

const rand = (min: number, max: number) => min + Math.random() * (max - min);

function resolveEffectGeo(params: { id?: string; targetId?: string }, context: CommandContext): EffectGeo {
    const targetId = resolveTargetId(params as Record<string, unknown>, context);
    const liveEl = targetId ? resolveTargetElement(targetId, context) : null;
    if (liveEl && liveEl !== document.body && typeof liveEl.getBoundingClientRect === "function") {
        const rect = liveEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
            return {
                x: Math.round(rect.left),
                y: Math.round(rect.top),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                centerX: Math.round(rect.left + rect.width / 2),
                centerY: Math.round(rect.top + rect.height / 2)
            };
        }
    }
    return context.geometry ?? {
        x: Math.round(window.innerWidth / 2 - 80),
        y: Math.round(window.innerHeight / 2 - 20),
        width: 160,
        height: 40,
        centerX: Math.round(window.innerWidth / 2),
        centerY: Math.round(window.innerHeight / 2)
    };
}

function runCanvasEffect(step: FrameStepper): void {
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:99999";
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    document.body.appendChild(canvas);

    const ctx = canvas.getContext("2d")!;
    let cleaned = false;
    const handleResize = () => {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
    };
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        clearTimeout(safetyTimer);
        window.removeEventListener("resize", handleResize);
        canvas.remove();
    };
    window.addEventListener("resize", handleResize);
    const safetyTimer = setTimeout(cleanup, 3000);

    const tick = () => {
        if (cleaned || document.hidden || !canvas.isConnected) {
            cleanup();
            return;
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (step(ctx)) requestAnimationFrame(tick);
        else cleanup();
    };
    tick();
}

const createMeteor: EffectFactory = ({ centerX, centerY }) => {
    const angles = [0.72, 0.78, 0.68, 0.82, 0.75];
    const spawns = [
        [60, -120, 0], [140, -90, 6], [-20, -150, 14], [180, -160, 20], [90, -200, 28]
    ];
    const meteors = spawns.map(([dx, dy, delay], i) => ({
        x: centerX + dx + rand(-20, 20),
        y: centerY + dy + rand(-15, 15),
        len: rand(100, 170),
        speed: rand(7.5, 11),
        angle: Math.PI * angles[i] + rand(-0.03, 0.03),
        w: rand(2, 3.5),
        alpha: 1,
        decay: rand(0.012, 0.02),
        delay,
        head: i % 2 === 0 ? "#FFFFFF" : "#E3FAFC",
        tail: i % 2 === 0 ? "rgba(92,124,250,0)" : "rgba(34,184,207,0)"
    }));
    const dust: Array<{ x: number; y: number; size: number; alpha: number; decay: number }> = [];

    return (ctx) => {
        let alive = false;
        for (const d of dust) {
            if (d.alpha <= 0) continue;
            alive = true;
            d.alpha -= d.decay;
            ctx.save();
            ctx.globalAlpha = Math.max(0, d.alpha);
            ctx.fillStyle = "#A5D8FF";
            ctx.shadowBlur = 6;
            ctx.shadowColor = "#A5D8FF";
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
        for (const m of meteors) {
            if (m.delay > 0) { m.delay--; alive = true; continue; }
            if (m.alpha <= 0) continue;
            alive = true;
            const ca = Math.cos(m.angle), sa = Math.sin(m.angle);
            m.x += ca * m.speed;
            m.y += sa * m.speed;
            m.alpha -= m.decay;
            if (Math.random() > 0.35 && m.alpha > 0.15) {
                dust.push({ x: m.x + rand(-4, 4), y: m.y + rand(-4, 4), size: rand(1.2, 3.4), alpha: m.alpha * 0.85, decay: rand(0.02, 0.04) });
            }
            const tx = m.x - ca * m.len, ty = m.y - sa * m.len;
            ctx.save();
            ctx.globalAlpha = Math.max(0, m.alpha);
            const grad = ctx.createLinearGradient(m.x, m.y, tx, ty);
            grad.addColorStop(0, m.head);
            grad.addColorStop(0.25, "rgba(116,192,252,0.85)");
            grad.addColorStop(0.65, "rgba(74,144,226,0.45)");
            grad.addColorStop(1, m.tail);
            ctx.strokeStyle = grad;
            ctx.lineWidth = m.w;
            ctx.lineCap = "round";
            ctx.shadowBlur = 12;
            ctx.shadowColor = "#4DABF7";
            ctx.beginPath();
            ctx.moveTo(m.x, m.y);
            ctx.lineTo(tx, ty);
            ctx.stroke();
            ctx.fillStyle = "#FFFFFF";
            ctx.shadowBlur = 16;
            ctx.shadowColor = "#FFFFFF";
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.w * 1.3, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
        return alive;
    };
};

const createNeonScan: EffectFactory = ({ x, y, width, height }) => {
    const pad = 4, rx = x - pad, ry = y - pad, rw = width + pad * 2, rh = height + pad * 2;
    const perimeter = (rw + rh) * 2;
    let progress = 0;

    return (ctx) => {
        progress += 0.032;
        if (progress > 1.25) return false;
        const cur = progress * perimeter;
        const head = Math.min(cur, perimeter);
        const tail = Math.max(0, cur - perimeter * 0.4);
        ctx.save();
        ctx.globalAlpha = progress > 0.85 ? Math.max(0, (1.25 - progress) / 0.4) : 1;
        ctx.beginPath();
        ctx.roundRect(rx, ry, rw, rh, 6);
        ctx.strokeStyle = "#4DABF7";
        ctx.lineWidth = 2.5;
        ctx.shadowBlur = 12;
        ctx.shadowColor = "#339AF0";
        ctx.setLineDash([perimeter * 0.35, perimeter]);
        ctx.lineDashOffset = -tail;
        ctx.stroke();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 3.5;
        ctx.shadowBlur = 16;
        ctx.shadowColor = "#FFFFFF";
        ctx.setLineDash([16, perimeter]);
        ctx.lineDashOffset = -head;
        ctx.stroke();
        ctx.restore();
        return true;
    };
};

const createBubble: EffectFactory = ({ x, y, width, height }) => {
    const items = Array.from({ length: 20 }, () => ({
        x: x + rand(0, width),
        y: y + height + rand(0, 15),
        vx: rand(-0.3, 0.3),
        vy: -rand(1.5, 3.7),
        r: rand(6, 17),
        wobble: rand(0, Math.PI * 2),
        wobbleSpeed: rand(0.04, 0.08),
        alpha: 0.85,
        decay: rand(0.008, 0.015),
        hue: rand(180, 270)
    }));

    return (ctx) => {
        let alive = false;
        for (const b of items) {
            if (b.alpha <= 0) continue;
            alive = true;
            b.wobble += b.wobbleSpeed;
            b.x += b.vx + Math.sin(b.wobble) * 0.6;
            b.y += b.vy;
            b.alpha -= b.decay;
            if (b.alpha <= 0) continue;
            ctx.save();
            ctx.globalAlpha = b.alpha;
            const grad = ctx.createRadialGradient(b.x - b.r * 0.3, b.y - b.r * 0.3, b.r * 0.1, b.x, b.y, b.r);
            grad.addColorStop(0, "rgba(255,255,255,0.2)");
            grad.addColorStop(0.7, `hsla(${b.hue},90%,75%,0.15)`);
            grad.addColorStop(1, `hsla(${b.hue + 40},95%,65%,0.65)`);
            ctx.fillStyle = grad;
            ctx.strokeStyle = `hsla(${b.hue},100%,85%,0.8)`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = "rgba(255,255,255,0.85)";
            ctx.beginPath();
            ctx.ellipse(b.x - b.r * 0.38, b.y - b.r * 0.38, b.r * 0.3, b.r * 0.18, -Math.PI / 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
        return alive;
    };
};

const createBreeze: EffectFactory = ({ centerX, centerY, width, height }) => {
    const colors = ["#51CF66", "#40C057", "#2F9E44", "#37B24D", "#69DB7C", "#8CE99A", "#96F2D7"];
    const leaves = Array.from({ length: 28 }, () => ({
        x: centerX - width / 2 - 20 + rand(0, width + 40),
        y: centerY + rand(-height / 2, height / 2),
        vx: rand(2.2, 5.7),
        vy: rand(-1.25, 0.25),
        sway: rand(0, Math.PI * 2),
        swaySpeed: rand(0.03, 0.07),
        rot: rand(0, Math.PI * 2),
        rotSpeed: rand(-0.03, 0.03),
        size: rand(7, 13),
        alpha: 1,
        decay: rand(0.008, 0.016),
        color: colors[Math.floor(Math.random() * colors.length)]
    }));

    return (ctx) => {
        let alive = false;
        for (const l of leaves) {
            if (l.alpha <= 0) continue;
            alive = true;
            l.sway += l.swaySpeed;
            l.x += l.vx;
            l.y += l.vy + Math.sin(l.sway) * 0.8;
            l.rot += l.rotSpeed;
            l.alpha -= l.decay;
            if (l.alpha <= 0) continue;
            ctx.save();
            ctx.globalAlpha = l.alpha;
            ctx.translate(l.x, l.y);
            ctx.rotate(l.rot);
            ctx.scale(Math.cos(l.sway), 1);
            ctx.fillStyle = l.color;
            ctx.shadowBlur = 4;
            ctx.shadowColor = "rgba(64,192,87,0.4)";
            ctx.beginPath();
            ctx.moveTo(-l.size, 0);
            ctx.quadraticCurveTo(0, -l.size * 0.65, l.size, 0);
            ctx.quadraticCurveTo(0, l.size * 0.65, -l.size, 0);
            ctx.fill();
            ctx.strokeStyle = "rgba(255,255,255,0.4)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(-l.size * 0.7, 0);
            ctx.lineTo(l.size * 0.7, 0);
            ctx.stroke();
            ctx.restore();
        }
        return alive;
    };
};

const createRain: EffectFactory = ({ y, width, height, centerX }) => {
    const spread = Math.max(300, width + 180);
    const angle = Math.PI * 0.44;
    const ca = Math.cos(angle), sa = Math.sin(angle);
    const drops = Array.from({ length: 42 }, () => ({
        x: centerX - spread / 2 + rand(0, spread),
        y: Math.max(0, y - rand(220, 400)),
        len: rand(16, 36),
        speed: rand(13, 20),
        w: rand(1.4, 2.2),
        alpha: rand(0.75, 1),
        targetY: y + height * 0.2 + rand(0, height * 0.7 + 45),
        delay: Math.floor(rand(0, 26))
    }));
    const ripples: Array<{ x: number; y: number; r: number; alpha: number }> = [];
    const splashes: Array<{ x: number; y: number; vx: number; vy: number; size: number; alpha: number }> = [];

    return (ctx) => {
        let alive = false;
        for (const d of drops) {
            if (d.delay > 0) { d.delay--; alive = true; continue; }
            if (d.y >= d.targetY) continue;
            alive = true;
            d.x += ca * d.speed;
            d.y += sa * d.speed;
            ctx.strokeStyle = `rgba(28,120,242,${d.alpha * 0.88})`;
            ctx.lineWidth = d.w;
            ctx.lineCap = "round";
            ctx.beginPath();
            ctx.moveTo(d.x, d.y);
            ctx.lineTo(d.x - ca * d.len, d.y - sa * d.len);
            ctx.stroke();
            if (d.y >= d.targetY) {
                ripples.push({ x: d.x, y: d.targetY, r: 2, alpha: 0.8 });
                const n = 2 + Math.floor(Math.random() * 2);
                for (let i = 0; i < n; i++) {
                    const a = -Math.PI * rand(0.2, 0.8), sp = rand(1.4, 3.6);
                    splashes.push({ x: d.x, y: d.targetY, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, size: rand(1.2, 2), alpha: 0.85 });
                }
            }
        }
        for (let i = ripples.length - 1; i >= 0; i--) {
            const r = ripples[i];
            if (r.alpha <= 0.01) { ripples.splice(i, 1); continue; }
            alive = true;
            r.r += 0.55;
            r.alpha -= 0.028;
            ctx.strokeStyle = `rgba(24,115,235,${Math.max(0, r.alpha)})`;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.ellipse(r.x, r.y, r.r, r.r * 0.45, 0, 0, Math.PI * 2);
            ctx.stroke();
        }
        for (let i = splashes.length - 1; i >= 0; i--) {
            const sp = splashes[i];
            if (sp.alpha <= 0.01) { splashes.splice(i, 1); continue; }
            alive = true;
            sp.vy += 0.12;
            sp.x += sp.vx;
            sp.y += sp.vy;
            sp.alpha -= 0.038;
            ctx.fillStyle = `rgba(32,130,250,${Math.max(0, sp.alpha * 0.9)})`;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.size, 0, Math.PI * 2);
            ctx.fill();
        }
        return alive;
    };
};

const createFlame: EffectFactory = ({ centerX, y, height }) => {
    const baseY = y + height + 2;
    const flames: Array<{ x: number; y: number; vx: number; vy: number; size: number; initSize: number; alpha: number; decay: number; hue: number; age: number; freq: number }> = [];
    const embers: Array<{ x: number; y: number; vx: number; vy: number; size: number; alpha: number; decay: number; hue: number; age: number; freq: number }> = [];
    let spawnFrames = 42, frame = 0;

    return (ctx) => {
        let alive = spawnFrames > 0;
        frame++;
        if (spawnFrames > 0) {
            spawnFrames--;
            for (let i = 0; i < 3 + Math.floor(Math.random() * 3); i++) {
                const size = rand(15, 31);
                flames.push({
                    x: centerX + (Math.random() - 0.5 + (Math.random() - 0.5)) * 30,
                    y: baseY + rand(-3, 3),
                    vx: rand(0.6, 1.4), vy: -rand(2.8, 6),
                    size, initSize: size, alpha: 0.9, decay: rand(0.018, 0.03),
                    hue: rand(52, 60), age: 0, freq: rand(0.09, 0.14)
                });
            }
            for (let i = 0; i < 1 + Math.floor(Math.random() * 2); i++) {
                embers.push({
                    x: centerX + rand(-18, 18), y: baseY - rand(0, 8),
                    vx: rand(1.2, 2.8), vy: -rand(3.5, 7.5),
                    size: rand(1.5, 3.3), alpha: 1, decay: rand(0.014, 0.026),
                    hue: rand(35, 60), age: 0, freq: rand(0.07, 0.13)
                });
            }
        }
        const wind = 1 + Math.sin(frame * 0.08) * 0.5;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (let i = flames.length - 1; i >= 0; i--) {
            const p = flames[i];
            if (p.alpha <= 0.03 || p.size <= 0.8) { flames.splice(i, 1); continue; }
            alive = true;
            p.age++;
            p.x += p.vx * wind + Math.sin(p.age * p.freq) * 1.2;
            p.y += p.vy;
            p.vy *= 0.97;
            p.alpha -= p.decay;
            p.size = Math.max(0.5, p.initSize * (p.alpha / 0.9));
            p.hue = Math.max(0, p.hue - 1.3);
            const r = Math.max(0.8, p.size);
            const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
            grad.addColorStop(0, `hsla(${Math.min(60, p.hue + 14)},100%,88%,${p.alpha})`);
            grad.addColorStop(0.35, `hsla(${p.hue},100%,${48 + (p.hue / 60) * 22}%,${Math.max(0, p.alpha * 0.8)})`);
            grad.addColorStop(1, `hsla(${p.hue},100%,25%,0)`);
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
        for (let i = embers.length - 1; i >= 0; i--) {
            const em = embers[i];
            if (em.alpha <= 0.02) { embers.splice(i, 1); continue; }
            alive = true;
            em.age++;
            em.x += em.vx * wind + Math.sin(em.age * em.freq) * 1.5;
            em.y += em.vy;
            em.vy *= 0.985;
            em.alpha -= em.decay;
            ctx.save();
            ctx.globalAlpha = Math.max(0, em.alpha);
            ctx.fillStyle = `hsl(${em.hue},100%,75%)`;
            ctx.shadowBlur = 6;
            ctx.shadowColor = `hsl(${em.hue},100%,60%)`;
            ctx.beginPath();
            ctx.arc(em.x, em.y, Math.max(0.5, em.size), 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
        return alive;
    };
};

const createFireworks: EffectFactory = ({ centerX, centerY }) => {
    const hues = [0, 30, 50, 120, 180, 240, 280, 330];
    const particles = Array.from({ length: 80 }, () => {
        const a = rand(0, Math.PI * 2), sp = rand(2, 8);
        return {
            x: centerX, y: centerY, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
            alpha: 1, decay: rand(0.01, 0.025),
            color: `hsl(${hues[Math.floor(Math.random() * hues.length)]},100%,65%)`,
            size: rand(2.5, 5)
        };
    });

    return (ctx) => {
        let alive = false;
        for (const p of particles) {
            if (p.alpha <= 0) continue;
            alive = true;
            p.vx *= 0.98;
            p.vy = p.vy * 0.98 + 0.15;
            p.x += p.vx;
            p.y += p.vy;
            p.alpha -= p.decay;
            if (p.alpha <= 0) continue;
            ctx.save();
            ctx.globalAlpha = p.alpha;
            ctx.fillStyle = p.color;
            ctx.shadowBlur = 6;
            ctx.shadowColor = p.color;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
        return alive;
    };
};

const EFFECT_FACTORIES: Record<string, [string, EffectFactory]> = {
    meteor: ["meteor", createMeteor],
    shooting_star: ["meteor", createMeteor],
    neon_scan: ["neon_scan", createNeonScan],
    neon: ["neon_scan", createNeonScan],
    scan: ["neon_scan", createNeonScan],
    bubble: ["bubble", createBubble],
    bubbles: ["bubble", createBubble],
    breeze: ["breeze", createBreeze],
    rain: ["rain", createRain],
    raindrop: ["rain", createRain],
    flame: ["flame", createFlame],
    fire: ["flame", createFlame],
    fireworks: ["fireworks", createFireworks]
};

export async function triggerVisualEffect(
    params: { id?: string; targetId?: string; type?: string },
    context: CommandContext
) {
    const rawType = String(params?.type || "fireworks").toLowerCase().trim();
    if (document.hidden) {
        return { success: true, method: "skipped", detail: `Visual effect [${rawType}] skipped while window hidden.` };
    }
    const [canonical, factory] = EFFECT_FACTORIES[rawType] ?? EFFECT_FACTORIES.fireworks;
    runCanvasEffect(factory(resolveEffectGeo(params, context)));
    return { success: true, method: "custom", detail: `Visual effect [${canonical}] played.` };
}
