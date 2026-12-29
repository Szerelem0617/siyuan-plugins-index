// Index Plugin Entry
import { fetchSyncPost, Plugin } from "siyuan";
import { setI18n, setPlugin } from "./shared/utils";
import "./ui/styles/tokens.css";
import "./ui/styles/utilities.css";
import "./ui/styles/homepage.css";
import { createDialog, initTopbar } from "./ui/topbar";
import { settings, CONFIG } from "./core/settings";
import { buildDoc as buildDocNew } from "./features/insert-moc/builder-menu";
import { addDataMenuItems } from "./features/av/list/menu";
import { addAVMenuItems, avEventHandler } from "./features/av/attribute-view/events";
import { updateIndex, execAutoUpdate } from "./events/protyle-event";
import { initEmojiEvent, removeEmojiEvent } from "./events/emoji-event";
import { addSlash } from "./core/slash";
import { isDevInitSysEnabled } from "./features/command/registration";
import { decodeBtnHref } from "./features/command/global-registration/inline-button";
import type { CommandContext } from "./features/command/command-dispatcher";
import { addBlockEntryMenuItems, addPageEntryMenuItems } from "./features/command/menu-hooks";
import { refreshSupertagRegistry, syncGlobalSupertagsCache } from "./features/command/utils/sync-service";
import { commandRegistry } from "./features/command/registry/command-registry";
import { dispatchCommand } from "./features/command/command-dispatcher";
import { 
    supertagMonitor, 
    supertagBinder,
    initSupertagPalette, 
    destroySupertagPalette,
    SupertagRenderer, 
    initTagMenuInterceptor,
    destroyTagMenuInterceptor,
    supertagAVProjector,
    avProjectionToggle,
    initDockInspector,
    destroyDockInspector,
    updateDockDom,
    initDockWorkbench,
    destroyDockWorkbench,
    updateWorkbenchDockDom,
    activeBlockTracker
} from "./features/unified-attributes";
import { refreshEntryRegistrations, destroyEntryRegistrations } from "./features/command/global-registration/entry-registration";
import { initInlineButtonListener, destroyInlineButtonListener, handleBtnPaste, handleTitleTagPaste } from "./features/command/global-registration/inline-button";
import { initCommandPalette, destroyCommandPalette } from "./features/command/global-registration/command-palette";
import { backgroundScheduler } from "./features/command/background/background-scheduler";
import { initAvHeaderIndicators, destroyAvHeaderIndicators } from "./features/av/hint";
import { version } from "../plugin.json";
import { commandStore } from "./features/command/store/command-store";
import { flushAllStores } from "./features/command/store/persist-gate";
import { supertagStore } from "./features/unified-attributes/store/supertag-store";
import { runtimeStore } from "./features/unified-attributes/store/runtime-store";
import { triggerVisualEffect } from "./features/command/effect/visual-effect";
import { initAvVaultTreeHider, destroyAvVaultTreeHider } from "./features/unified-attributes/projection/av-vault";
import { triggerShowMessage } from "./features/command/effect/show-message";
import { triggerSafeUpdateBlock } from "./features/command/effect/safe-update-block";
import { triggerToggleSupertag } from "./features/command/effect/toggle-supertag";
import { triggerInsertBlockBelow } from "./features/command/effect/insert-block-below";
import { handleOpenTargetCommand } from "./features/command/effect/open-target";
import { handleOpenDailyNoteCommand } from "./features/command/effect/open-daily-note";
import { triggerMoveContent } from "./features/command/effect/move-content";
import { triggerDeleteContent } from "./features/command/effect/delete-content";
import { triggerDuplicateContent } from "./features/command/effect/duplicate-content";
import { triggerToggleFlashcard } from "./features/command/effect/toggle-flashcard";
import {
    triggerInsertIndex,
    triggerInsertOutline
} from "./features/command/effect/moc-and-list";
import { triggerExtractToSubdoc } from "./features/command/effect/extract-to-subdoc";
import { registerAllAgentCapabilities } from "./features/agentic";
import { enqueueNewDocDirectIngest, destroyDirectIngest } from "./features/av/list/direct-ingest";
import { initHomepage, destroyHomepage, syncHomepageState } from "./features/homepage";

const DOC_CREATE_WS_CMDS = new Set(["create", "heading2doc", "li2doc", "createdailynote"]);

export default class IndexPlugin extends Plugin {
    private switchHandler: any;
    private docCreateWsHandler: ((event: any) => void) | null = null;
    private lastActiveDoc: { rootId: string, notebookId: string, path: string } | null = null;
    private openUrlPluginHandler?: (event: any) => void;
    private settingChangeHandler?: ((e: CustomEvent) => void) | null = null;
    private protyleLoadedHandler?: (event: any) => void;
    private isDevFeaturesEnabled = false;
    private isDevRuntimeInitialized = false;
    private isBuiltinCommandsLoaded = false;

    /** 一次性平滑迁移旧前缀数据文件与隐藏 AV 仓库名（完成后写入标记，后续启动零开销） */
    private async migrateLegacyNamespace(): Promise<void> {
        const mig = await this.loadData("index-migrations.json");
        if (mig && typeof mig === "object" && mig.indexRenameDone) return;

        for (const key of ["migrations", "home", "commands", "supertags", "runtime"]) {
            const oldName = `indexos-${key}.json`;
            const newName = `index-${key}.json`;
            const oldData = await this.loadData(oldName);
            if (oldData == null || oldData === "") continue;
            const curData = await this.loadData(newName);
            if (curData == null || curData === "") {
                await this.saveData(newName, oldData);
            }
            await this.removeData(oldName);
        }

        const lsRes = await fetchSyncPost("/api/notebook/lsNotebooks", {});
        const notebooks: any[] = lsRes?.data?.notebooks || [];
        const oldVault = notebooks.find(n => n?.name === "IndexOS_AV_Vault");
        if (oldVault?.id && !notebooks.some(n => n?.name === "Index_AV_Vault")) {
            await fetchSyncPost("/api/notebook/renameNotebook", {
                notebook: oldVault.id,
                name: "Index_AV_Vault"
            });
            const sqlRes = await fetchSyncPost("/api/query/sql", {
                stmt: `SELECT id FROM blocks WHERE type = 'd' AND box = '${oldVault.id}' AND ial LIKE '%custom-indexos-av-vault%'`
            });
            for (const row of (sqlRes?.data || [])) {
                if (!row?.id) continue;
                const attrRes = await fetchSyncPost("/api/attr/getBlockAttrs", { id: row.id });
                const a = attrRes?.data || {};
                const patch: Record<string, string> = {};
                if (a["custom-indexos-av-vault"]) {
                    patch["custom-index-av-vault"] = a["custom-indexos-av-vault"];
                    patch["custom-indexos-av-vault"] = "";
                }
                if (a["custom-indexos-av-vault-av"]) {
                    patch["custom-index-av-vault-av"] = a["custom-indexos-av-vault-av"];
                    patch["custom-indexos-av-vault-av"] = "";
                }
                if (Object.keys(patch).length > 0) {
                    await fetchSyncPost("/api/attr/setBlockAttrs", { id: row.id, attrs: patch });
                }
            }
        }

        const latestMig = await this.loadData("index-migrations.json");
        await this.saveData("index-migrations.json", {
            ...(latestMig && typeof latestMig === "object" ? latestMig : {}),
            indexRenameDone: true
        });
    }

    //加载插件
    async onload() {
        console.log(`IndexPlugin onload v${version}`);
        setI18n(this.i18n);
        setPlugin(this);
        this.init();
        await settings.initData();
        addSlash(); // Rebuild slash items after settings are loaded
        await initTopbar();

        // 基础稳定功能：目录构建与自动更新（完全独立于实验性 Index 功能）
        this.eventBus.on("click-blockicon", buildDocNew);
        this.eventBus.on("loaded-protyle-static", this.onStaticProtyleLoaded);

        this.switchHandler = this.onTabSwitch.bind(this);
        this.eventBus.on("switch-protyle", this.switchHandler);

        this.docCreateWsHandler = (event: any) => {
            const detail = event?.detail || event;
            if (DOC_CREATE_WS_CMDS.has(detail?.cmd) && detail?.data) {
                enqueueNewDocDirectIngest(detail.data);
            }
        };
        this.eventBus.on("ws-main", this.docCreateWsHandler);

        initEmojiEvent();
        await this.migrateLegacyNamespace();
        void initAvVaultTreeHider(); // 始终对已存在的 Index_AV_Vault 保持隔离与隐藏（只读，不主动创建）

        this.protyleLoadedHandler = (event: any) => {
            const protyle = event?.detail?.protyle;
            if (protyle) {
                (window as any).activeProtyleInstance = protyle;
                if (!this.lastActiveDoc && protyle.block?.rootID && !protyle.block?.showAll) {
                    this.lastActiveDoc = {
                        rootId: protyle.block.rootID,
                        notebookId: protyle.notebookId,
                        path: protyle.path
                    };
                }
                if (this.isDevFeaturesEnabled) {
                    SupertagRenderer.render(protyle);
                }
            }
        };

        // 内置基础命令与执行器始终就绪（纯内存注册，无 UI 面板/SQLite 开销），确保主页默认快捷命令在不开启开发者模式时也能正常触发
        await this.ensureBuiltinCommandsLoaded();

        // 原生主页功能独立开关（默认开启，不依赖开发者模式）
        if (settings.get("homepageEnabled") ?? true) {
            await initHomepage(this);
        }

        // 严格根据开发者模式（默认关闭）加载高级实验功能
        if (isDevInitSysEnabled()) {
            await this.enableDevFeatures();
        }

        // 兜底：仅在开发者模式开启时同步 Dock 显隐状态
        this.onLayoutReady = () => {
            syncHomepageState();
            if (this.isDevFeaturesEnabled) {
                updateDockDom(this);
                updateWorkbenchDockDom(this);
            }
        };

        // 监听设置变化事件，实现主页功能与开发者模式开关实时双向生效
        this.settingChangeHandler = (e: CustomEvent) => {
            if (e.detail?.key === "homepageEnabled") {
                if (e.detail.value) {
                    void initHomepage(this);
                } else {
                    destroyHomepage();
                }
            } else if (e.detail?.key === "devMode") {
                if (e.detail.value) {
                    void this.enableDevFeatures();
                } else {
                    this.disableDevFeatures();
                }
            }
        };
        window.addEventListener("index-plugin-setting-changed", this.settingChangeHandler);

        // paste 钩子始终激活：只对 siyuan-btn:// 链接生效，与实验模式无关
        this.eventBus.on("paste", handleBtnPaste);
        window.addEventListener("paste", handleTitleTagPaste, true);
    }

    /**
     * 轻量注册内置命令定义并绑定执行器（无 Dock/菜单/SQLite 副作用，支持非开发者模式下的命令直接调用）
     */
    private async ensureBuiltinCommandsLoaded() {
        if (this.isBuiltinCommandsLoaded) return;
        this.isBuiltinCommandsLoaded = true;

        commandRegistry.loadBuiltins();

        const [{ updateBlockAttribute }, { triggerCreatePage }] = await Promise.all([
            import("./features/command/effect/set-block-attribute"),
            import("./features/command/effect/create-page")
        ]);
        const builtinExecutors: [string, any][] = [
            ["index.visualEffect", triggerVisualEffect],
            ["index.showToast", triggerShowMessage],
            ["index.safeUpdateBlock", triggerSafeUpdateBlock],
            ["index.toggleSupertag", triggerToggleSupertag],
            ["index.openTarget", handleOpenTargetCommand],
            ["index.openDailyNote", handleOpenDailyNoteCommand],
            ["index.insertContentBelow", triggerInsertBlockBelow],
            ["index.updateBlockAttribute", updateBlockAttribute],
            ["index.moveContent", triggerMoveContent],
            ["index.deleteContent", triggerDeleteContent],
            ["index.toggleFlashcard", triggerToggleFlashcard],
            ["index.duplicateContent", triggerDuplicateContent],
            ["index.createPage", triggerCreatePage],
            ["index.insertIndex", triggerInsertIndex],
            ["index.insertOutline", triggerInsertOutline],
            ["index.extractToSubdoc", triggerExtractToSubdoc]
        ];
        for (const [id, executor] of builtinExecutors) {
            commandStore.bindExecutor(id, executor);
        }
    }

    /**
     * 仅在开发者模式首次开启时初始化 Index 底层运行时（全局 API、Agent、SQLite 底座与协议监听）
     */
    private async ensureDevRuntimeInitialized() {
        if (this.isDevRuntimeInitialized) return;
        this.isDevRuntimeInitialized = true;

        await this.ensureBuiltinCommandsLoaded();
        await supertagBinder.loadPrefs();

        (window as any).index = {
            commands: {
                registerCommand: (def: any) => commandRegistry.registerCommand(def),
                unregisterPlugin: (pluginName: string) => commandRegistry.unregisterPlugin(pluginName),
                getCommand: (id: string) => commandRegistry.getCommand(id),
                executeCommand: (id: string, params?: any, context?: any) => dispatchCommand(id, params, context || { blockEl: document.body, protyleEl: null })
            },
            supertag: {
                projectToAV: (tagName: string, avId: string) => supertagAVProjector.projectSupertagToAV(tagName, avId),
                bindToAV: (tagName: string, avId: string) => supertagAVProjector.bindTagToAV(tagName, avId),
                /**
                 * 外部插件幂等注册 Supertag：
                 * 仅当该标签尚不存在于 supertagStore 时创建并刷新注册表；已存在则直接跳过，绝不覆盖用户配置。
                 * 返回 true 表示本次新建，false 表示已存在或名称无效。
                 */
                registerSupertag: async (def: {
                    name: string;
                    description?: string;
                    scope?: "entity" | "block" | "both";
                    schema?: any[];
                    defaults?: any[];
                    widget?: any;
                    rules?: any[];
                }): Promise<boolean> => {
                    await supertagStore.init();
                    const clean = String(def?.name || "").replace(/^#+/, "").trim().toLowerCase();
                    if (!clean || supertagStore.get(clean)) return false;
                    const { parseSupertagRules } = await import("./features/command/utils/supertag-rules");
                    const normalizedRules = Array.isArray(def.rules)
                        ? parseSupertagRules(JSON.stringify(def.rules))
                        : [];
                    supertagStore.ensure(clean, {
                        enabled: true,
                        isBuiltin: false,
                        scope: def.scope || "entity",
                        description: def.description || "",
                        schema: Array.isArray(def.schema) ? def.schema : [],
                        defaults: Array.isArray(def.defaults) ? def.defaults : [],
                        widget: def.widget ?? null,
                        rules: normalizedRules
                    });
                    const { refreshSupertagRegistry } = await import("./features/command/utils/sync-service");
                    await refreshSupertagRegistry();
                    return true;
                },
                getSupertag: (tagName: string) => supertagStore.get(tagName)
            }
        };

        registerAllAgentCapabilities(this);

        this.openUrlPluginHandler = (event: any) => {
            if (!this.isDevFeaturesEnabled) return;
            const url = event?.detail?.url || event?.url;
            if (url) {
                const payload = decodeBtnHref(url);
                if (payload && payload.command) {
                    const resolved = commandStore.get(payload.command) || commandStore.findByNameOrId(payload.command);
                    const commandRef = resolved?.id || payload.command;
                    const activeProtyle = (window as any).activeProtyleInstance;
                    const blockEl = activeProtyle?.element?.querySelector(".protyle-wysiwyg--select") || document.activeElement;
                    const context: CommandContext = {
                        blockEl: blockEl as HTMLElement,
                        protyleEl: activeProtyle?.element || null
                    };
                    dispatchCommand(commandRef, payload.param, context);
                }
            }
        };
        this.eventBus.on("open-siyuan-url-plugin", this.openUrlPluginHandler);

        await Promise.all([
            commandStore.init(),
            supertagStore.init(),
            runtimeStore.init()
        ]);
        if (this.isDevFeaturesEnabled) {
            void syncGlobalSupertagsCache();
        }
        window.dispatchEvent(new CustomEvent("index-ready", { detail: (window as any).index }));
    }

    /**
     * 启用开发者模式高级实验功能（Supertag、AV 投影、命令系统与 SQLite 控制台）
     */
    public async enableDevFeatures() {
        if (this.isDevFeaturesEnabled) return;
        this.isDevFeaturesEnabled = true;

        await this.ensureDevRuntimeInitialized();

        // 1. Supertag 系统与侧边栏 Dock（仅在 devMode 开启时注册）
        initDockInspector(this);
        initDockWorkbench(this);
        supertagMonitor.init(this);
        SupertagRenderer.initAutoObserver();
        await initSupertagPalette(this);
        initTagMenuInterceptor();
        activeBlockTracker.init();
        updateDockDom(this);
        updateWorkbenchDockDom(this);

        // 2. 数据库与投影系统
        supertagAVProjector.installFetchHook();
        avProjectionToggle.init();
        avEventHandler.init();

        // 3. 命令系统与超级标签注册表初始化
        refreshSupertagRegistry();
        await refreshEntryRegistrations();
        initInlineButtonListener();
        initCommandPalette();
        initAvHeaderIndicators();
        backgroundScheduler.init(this);

        // 4. 事件监听挂载
        this.eventBus.on("click-blockicon", addDataMenuItems);
        this.eventBus.on("click-blockicon", addBlockEntryMenuItems);
        this.eventBus.on("open-menu-content", addBlockEntryMenuItems);
        this.eventBus.on("open-menu-doctree", addPageEntryMenuItems);
        this.eventBus.on("click-editortitleicon", addPageEntryMenuItems);
        this.eventBus.on("open-menu-av", addAVMenuItems);

        if (this.protyleLoadedHandler) {
            this.eventBus.on("loaded-protyle-static", this.protyleLoadedHandler);
            this.eventBus.on("loaded-protyle-dynamic", this.protyleLoadedHandler);
        }

        const activeProtyle = (window as any).activeProtyleInstance;
        if (activeProtyle) {
            SupertagRenderer.render(activeProtyle);
        }
    }

    /**
     * 禁用并彻底清理开发者模式高级实验功能，还原纯净环境
     */
    public disableDevFeatures() {
        if (!this.isDevFeaturesEnabled) return;
        this.isDevFeaturesEnabled = false;

        // 1. 解绑事件总线
        this.eventBus.off("click-blockicon", addDataMenuItems);
        this.eventBus.off("click-blockicon", addBlockEntryMenuItems);
        this.eventBus.off("open-menu-content", addBlockEntryMenuItems);
        this.eventBus.off("open-menu-doctree", addPageEntryMenuItems);
        this.eventBus.off("click-editortitleicon", addPageEntryMenuItems);
        this.eventBus.off("open-menu-av", addAVMenuItems);

        if (this.protyleLoadedHandler) {
            this.eventBus.off("loaded-protyle-static", this.protyleLoadedHandler);
            this.eventBus.off("loaded-protyle-dynamic", this.protyleLoadedHandler);
        }

        // 2. 命令系统与持久化刷盘清理
        void flushAllStores();
        destroyInlineButtonListener();
        destroyCommandPalette();
        destroyAvHeaderIndicators();
        destroyEntryRegistrations();
        backgroundScheduler.stop();

        // 3. 数据库与投影系统清理
        avProjectionToggle.destroy();
        supertagAVProjector.uninstallFetchHook();
        avEventHandler.destroy();

        // 4. Supertag 系统彻底清理
        destroyTagMenuInterceptor();
        destroySupertagPalette();
        SupertagRenderer.destroyAutoObserver();
        SupertagRenderer.clearAllPills();
        supertagMonitor.destroy();
        destroyDockInspector(this);
        destroyDockWorkbench(this);
    }

    onunload() {
        // 1. 彻底禁用与清理所有开发者模式功能、主页功能、所有 PersistGate 刷盘及托管库屏蔽器
        this.disableDevFeatures();
        destroyHomepage();
        void flushAllStores();
        destroyAvVaultTreeHider();

        // 2. 清理基础功能监听器
        this.eventBus.off("click-blockicon", buildDocNew);
        this.eventBus.off("loaded-protyle-static", this.onStaticProtyleLoaded);
        this.eventBus.off("switch-protyle", this.switchHandler);
        if (this.docCreateWsHandler) {
            this.eventBus.off("ws-main", this.docCreateWsHandler);
            this.docCreateWsHandler = null;
        }
        destroyDirectIngest();
        removeEmojiEvent();
        this.eventBus.off("paste", handleBtnPaste);
        window.removeEventListener("paste", handleTitleTagPaste, true);
        if (this.openUrlPluginHandler) {
            this.eventBus.off("open-siyuan-url-plugin", this.openUrlPluginHandler);
        }

        if (this.settingChangeHandler) {
            window.removeEventListener("index-plugin-setting-changed", this.settingChangeHandler);
            this.settingChangeHandler = null;
        }

        console.log("IndexPlugin onunload");
        
        // Clean up global API
        delete (window as any).index;
    }

    private onStaticProtyleLoaded = ({ detail }: any) => {
        const protyle = detail?.protyle;
        if (protyle?.block?.rootID && !protyle?.block?.showAll) {
            (window as any).activeProtyleInstance = protyle;
            if (!this.lastActiveDoc) {
                this.lastActiveDoc = {
                    rootId: protyle.block.rootID,
                    notebookId: protyle.notebookId,
                    path: protyle.path
                };
            }
        }
        void updateIndex({ detail });
    };

    private async onTabSwitch({ detail }: any) {
        const prevDoc = this.lastActiveDoc;
        const protyle = detail?.protyle;
        const nextRootId = protyle?.block?.rootID;

        // 同步更新活动文档指针，避免快速连续切页时状态错位
        if (protyle) {
            (window as any).activeProtyleInstance = protyle;
            if (protyle.block?.rootID) {
                this.lastActiveDoc = {
                    rootId: protyle.block.rootID,
                    notebookId: protyle.notebookId,
                    path: protyle.path
                };
            }
        }

        // 1. 切走上一个文档时触发自动更新（略等 150ms 让编辑器最后一次输入事务落盘）
        if (prevDoc && prevDoc.rootId !== nextRootId) {
            await new Promise(r => setTimeout(r, 150));
            await execAutoUpdate(prevDoc.rootId, prevDoc.notebookId, prevDoc.path);
        }

        // 2. 切入新文档时同样触发自动更新与视图刷新
        if (protyle) {
            if (protyle.block) {
                if (!protyle.block.showAll) {
                    await execAutoUpdate(protyle.block.rootID, protyle.notebookId, protyle.path);
                }
                if (this.isDevFeaturesEnabled) {
                    activeBlockTracker.forceInspectDocRoot(protyle.block.rootID);
                    void backgroundScheduler.triggerEventTasks("doc_opened", {
                        block_id: protyle.block.rootID,
                        root_id: protyle.block.rootID,
                        id: protyle.block.rootID
                    });
                }
            }
            if (this.isDevFeaturesEnabled) {
                SupertagRenderer.render(protyle);
            }
        }
    }

    uninstall() {
        this.removeData(CONFIG).catch(e => {
            console.error(`Uninstall [${this.name}] remove data [${CONFIG}] fail: ${e.message}`);
        });
    }

    async onDataChanged() {
        await settings.load();
        addSlash();
    }

    //获取i18n和插件类实例
    init() {
        setI18n(this.i18n);
        setPlugin(this);
        addSlash();
    }

    async openSetting() {
        await createDialog();
    }

}

