/** Test doubles for the Obsidian resolver and the runtime-composed view. */
type TestApp = Omit<Partial<AppLike>, 'workspace'> & {
    workspace?: Omit<Partial<WorkspaceLike>, 'getActiveViewOfType'> & {
        getActiveViewOfType?: (viewType: unknown) => Partial<MarkdownViewLike> | null;
    };
};
type TestBridge = Partial<Omit<WechatSyncBridgeServiceLike, 'getActiveClientDescriptor' | 'enqueueSyncArticle'>> & {
    getActiveClientDescriptor?: () => {
        status?: string;
        license?: { state: string; observedAt: number };
        connectionId?: string;
        capabilities?: Record<string, boolean>;
    } | null;
    enqueueSyncArticle?: (options: import('./services/wechatsync-bridge.js').BridgeArticleOptionsLike) => Promise<{ syncId: string; accepted: boolean }>;
};
type TestPlatform = { id: string; name: string; authKnown?: boolean; authenticated?: boolean; username?: string; error?: string };
type TestSyncSettings = {
    enabled?: boolean; port?: number; token?: string; supportedPlatforms?: TestPlatform[];
    selectedPlatforms?: string[]; recentTasks?: WechatsyncTaskSnapshotLike[];
    connectedClients?: Array<Record<string, unknown>>;
    policyCache?: { payload: Record<string, unknown>; signature: string; cachedAt: number } | null;
    connection?: { status?: string; checkedAt?: number; platforms?: TestPlatform[]; capabilities?: Record<string, boolean>; message?: string };
};
type TestPlugin = Omit<Partial<AppleStylePluginLike>, 'settings' | 'app' | 'getWechatSyncBridgeService'> & {
    settings: { [Key in keyof PluginSettingsLike as string extends Key ? never : Key extends 'ai' | 'multiPlatformSync' ? never : Key]?: PluginSettingsLike[Key] } & {
        ai?: Partial<AiSettingsLike> & { defaultStylePack?: string };
        multiPlatformSync?: TestSyncSettings;
        headingStyle?: string;
        enableEngagementCard?: boolean;
        lineHeight?: number | null;
        paragraphGap?: number | null;
        letterSpacing?: number | null;
        cardDefaults?: Partial<import('./services/card-settings-model.js').CardLayoutSettings>;
    };
    _settingsTab?: { display(): void; containerEl: Partial<HTMLElement> };
    app?: TestApp;
    getWechatSyncBridgeService?: () => TestBridge | WechatSyncBridgeServiceLike;
};
type TestView = Omit<AppleStyleViewContract, 'app' | 'plugin' | 'cardPublishModal' | 'cardPublishController'> & {
    app: TestApp;
    plugin: TestPlugin;
    cardPublishController: CardPublishController | null;
    cardPublishModal: ModalLike | null;
    articleSettingsWrapper?: ObsidianElementLike;
    stickerSettingsWrapper?: ObsidianElementLike;
    cardSettingsWrapper?: ObsidianElementLike;
};
type TestPluginConstructor = Pick<typeof import('./input.js').default, keyof typeof import('./input.js').default> & {
    new (app?: TestApp, manifest?: Partial<import('obsidian').PluginManifest>): Omit<import('./input.js').default, 'app'> & { app: TestApp };
};
type TestInputModule = Omit<typeof import('./input.js'), 'AppleStyleView' | 'AppleStylePlugin' | 'default' | 'AppleStyleSettingTab'> & {
    default: TestPluginConstructor;
    AppleStylePlugin: TestPluginConstructor;
    AppleStyleSettingTab: new (app: TestApp, plugin: TestPlugin) => AppleStyleSettingTabContract;
    AppleStyleView: { new (leaf: LeafLike | null, plugin: TestPlugin): TestView; prototype: TestView };
};

interface TestObsidianHost {
    Platform?: { isMobile: boolean };
    Modal: new (app: TestApp) => ModalLike;
    __applyExtensions: typeof import('./__mocks__/obsidian.js').__applyExtensions;
}
interface TestRequestHost {
    requestUrl: import('vitest').Mock<(params: import('obsidian').RequestUrlParam) => Promise<Partial<import('obsidian').RequestUrlResponse> | Pick<Response, 'arrayBuffer'> & { headers: Record<string, string> }>>;
}
