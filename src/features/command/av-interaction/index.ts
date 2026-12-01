import { initAvHeaderIndicators, destroyAvHeaderIndicators } from "../../av/hint";

/**
 * 初始化数据库交互快捷监听器
 */
export function initButtonLinkListener() {
    initAvHeaderIndicators();
}

export function destroyButtonLinkListener() {
    destroyAvHeaderIndicators();
}
