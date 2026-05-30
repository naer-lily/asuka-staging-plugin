# staging-plugin — 暂存画布

基于 [tldraw](https://tldraw.dev) 的无限画布暂存插件。将文本/图片/文件拖放或粘贴到一张可自由排布的无限画布中，支持缩放、撤销、多选、框选、resize、右键复制取出。

---

## 技术栈

| 层 | 技术 |
|---|---|
| 画布引擎 | [tldraw](https://www.npmjs.com/package/tldraw) v3.x |
| UI 框架 | React 18 + ReactDOM 18 |
| 构建 | esbuild（零配置，canvas-app.tsx → canvas-bundle.js） |
| 桌面运行时 | Electron 42（BrowserWindow + IPC + clipboard + shell） |
| 宿主插件接口 | asuka-plugin-types（Asuka.IPlugin 全局声明） |
| 文件/状态存储 | Node.js fs 同步 API，路径 `~/.asuka/data/staging-plugin/` |

---

## 文件结构 & 职责

```
staging-plugin/
├── index.ts              # [main process] 插件入口，BrowserWindow 单例，IPC handlers，三组命令
├── canvas-app.tsx         # [renderer process 源码] Tldraw 组件 + 三种自定义 ShapeUtil + 右键菜单 + 快捷键
├── canvas-bundle.js       # [renderer 构建产物] esbuild 打包结果（~1.6MB），由 canvas.html 加载
├── canvas-preload.js      # [主/渲染桥] contextBridge，暴露 window.asukaCanvas IPC 方法
├── canvas.html            # [静态壳] 引用 tldraw.css + canvas-bundle.js
├── package.json           # 依赖声明 + "build:canvas" 脚本
└── tsconfig.json          # ES2022 / CommonJS（用于 index.ts 类型检查）
```

### 重要：两个 TypeScript 上下文

- **`index.ts`** — 由 Asuka 宿主在 Electron **主进程**直接加载为 CommonJS 模块。`tsconfig.json` 控制其编译选项。可用全部 Node.js/Electron 主进程 API。
- **`canvas-app.tsx`** — 由 esbuild **独立打包**为浏览器 JS（`--platform=browser`）。它是一个自包含 React 应用，只能通过 `window.asukaCanvas` 与主进程通信。

**修改 `canvas-app.tsx` 后必须运行 `npm run build:canvas`**，否则画布加载的是旧 bundle。

---

## 构建

```bash
npm run build:canvas
# 展开: esbuild canvas-app.tsx --bundle --outfile=canvas-bundle.js
#        --format=iife --platform=browser --target=chrome120 --minify
```

esbuild 原生支持 TSX，无需额外配置。`--format=iife` 生成可被 `<script>` 直接加载的自执行函数。

---

## tldraw v3 关键概念（零基础速成）

如果你不了解 tldraw，以下概念足够上手修改本项目。

### 1. Editor — 一切 API 的入口

`Editor` 对象是画布的控制中心。你在 `Tldraw` 的 `onMount` 回调中获得它：

```tsx
<Tldraw onMount={(editor: Editor) => { /* 保存 editor 引用 */ }} />
```

常用 editor API：

```ts
editor.createShape({ type, x, y, props })  // 创建 shape
editor.updateShape({ id, type, props })      // 修改 shape
editor.deleteShape(id)                       // 删除 shape
editor.deleteShapes(ids)                     // 批量删除
editor.getShape(id)                          // 读 shape（返回 TLShape | undefined）
editor.getSelectedShapeIds()                 // 获取选中 shape 的 ID 集合
editor.getViewportScreenBounds()             // 视口在屏幕坐标中的范围
editor.screenToPage({ x, y })                // 屏幕坐标 → 画布坐标
editor.store                                 // 底层 Store 对象（数据/监听）
```

### 2. Shape — 画布上的每个物件

tldraw 中一切可见元素都是 Shape。每个 Shape 有：

| 属性 | 说明 |
|------|------|
| `id` | 唯一标识（`TLShapeId`，用 `createShapeId()` 生成） |
| `type` | 字符串，如 `'geo'`、`'arrow'`、`'staging-note'` |
| `x`, `y` | 画布坐标位置 |
| `rotation` | 旋转角度 |
| `props` | 自定义数据（不同 type 有不同结构） |

tldraw 内置了 geo、text、arrow、draw、note、image、frame 等 shape 类型。
我们添加了三种自定义 type：`staging-note`、`staging-image`、`staging-file`。

### 3. ShapeUtil — Shape 的"类定义"

每种 shape type 必须对应一个 `ShapeUtil` 子类，它告诉 tldraw 这个 shape **长什么样**、**怎么交互**、**如何序列化**。

**必须实现的方法：**

| 方法 | 职责 |
|------|------|
| `static type` | shape 类型字符串，如 `'staging-note'` |
| `static props: RecordProps<T>` | 声明 props 结构及其验证器，见下文 |
| `getDefaultProps()` | 新 shape 的默认 props |
| `component(shape)` | **核心**：返回 React JSX，渲染 shape 的外观 |
| `getGeometry(shape)` | 返回 Geometry2d，用于碰撞检测/吸附 |
| `getIndicatorPath(shape)` | 选中时的蓝色边框路径（返回 Path2D） |

**常见覆写：**

| 方法 | 默认 | 用途 |
|------|------|------|
| `canEdit()` | `false` | 设为 `true` 后双击进入编辑模式 |
| `canResize()` | `true` | 是否允许 resize |
| `isAspectRatioLocked()` | `false` | 锁定宽高比（如图片） |
| `onResize(shape, info)` | — | resize 时的坐标计算，通常调用 `resizeBox(shape, info)` |

### 4. Props 验证器（`T.*`）— 序列化的保障

Props 用 `T.*` 验证器声明。tldraw 用它来：
- 验证 store 中的数据合法性
- 序列化/反序列化时做类型安全检查
- 提供 TypeScript 类型推导

```ts
static override props: RecordProps<NoteShape> = {
  w: T.number,        // 宽度
  h: T.number,        // 高度
  content: T.string,  // 文本内容
}
```

可用验证器：`T.string`、`T.number`、`T.boolean`、`T.arrayOf(...)`、`T.literal('a')` 等。
**w 和 h 必须声明** — 它们不在基类中自动包含，tldraw 需要你显式定义。

### 5. Store — 数据层

Store 是 tldraw 的响应式数据容器。它的核心能力：

```ts
editor.store.getSnapshot()        // 获取完整快照 { document, session }
editor.store.loadSnapshot(state)  // 恢复快照
editor.store.listen(callback)     // 监听变更 → 返回取消订阅函数
```

`getSnapshot()` 返回的 `document` 包含所有 shape/binding 数据，`session` 包含视口位置/选中状态。
我们每次变更时 debounce 500ms 调用 `getSnapshot`，将 JSON 写入 `canvas-state.json`。

### 6. 模块增强（Module Augmentation）

为了让 TypeScript 知道自定义 shape 的 props 类型，需要在 `declare module 'tldraw'` 块中扩展 `TLGlobalShapePropsMap`：

```ts
declare module 'tldraw' {
  export interface TLGlobalShapePropsMap {
    'staging-note': { w: number; h: number; content: string }
    'staging-image': { w: number; h: number; filePath: string; fileName: string }
    'staging-file': { w: number; h: number; filePath: string; fileName: string; fileSize: number }
  }
}
```

**这一步是必须的**。没有它，TypeScript 无法推导 `shape.props` 的类型。

然后用 `TLShape<'staging-note'>` 定义类型别名：
```ts
type NoteShape = TLShape<'staging-note'>
```

### 7. 数据流全景

```
index.ts (主进程)                    canvas-app.tsx (渲染进程)
─────────────                       ──────────────────
plugin 拖放命令                       Tldraw 组件
  │ execute()                         │ onMount → 拿到 editor
  ├─ processItem()                    ├─ 注册 IPC 监听 (onItemsAdded)
  │   └─ copyFileSync / writeFileSync │   └─ 收到物品 → addItemToCanvas()
  │       把文件写入暂存目录              │       └─ editor.createShape()
  └─ sendToCanvas()                   │
      └─ webContents.send             ├─ editor.store.listen → debouncedSave
          'canvas:items-added' ────→  │   └─ getSnapshot → asuka.saveState
                                     │       └─ ipcRenderer.invoke
                                     │           'canvas:saveState' ────→
                                     │             写入 canvas-state.json
            ←──────────────────────── │
            ipcMain.handle            │
            'canvas:saveState'        │
```

---

## 如何添加新的自定义 Shape（完整步骤）

假设要添加一个"网址书签" shape。

### Step 1：声明类型常量 & 模块增强

```ts
// canvas-app.tsx 顶部
const BOOKMARK_TYPE = 'staging-bookmark' as const

declare module 'tldraw' {
  export interface TLGlobalShapePropsMap {
    // ... 已有的 ...
    [BOOKMARK_TYPE]: { w: number; h: number; url: string; title: string }
  }
}

type BookmarkShape = TLShape<typeof BOOKMARK_TYPE>
```

### Step 2：创建 ShapeUtil 类

```ts
class BookmarkShapeUtil extends ShapeUtil<BookmarkShape> {
  static override type = BOOKMARK_TYPE
  static override props: RecordProps<BookmarkShape> = {
    w: T.number,
    h: T.number,
    url: T.string,
    title: T.string,
  }

  getDefaultProps(): BookmarkShape['props'] {
    return { w: 280, h: 70, url: '', title: '未命名' }
  }

  override canEdit = () => false
  override canResize = () => true
  override isAspectRatioLocked = () => false

  getGeometry(shape: BookmarkShape): Geometry2d {
    return new Rectangle2d({ width: shape.props.w, height: shape.props.h, isFilled: true })
  }

  override onResize(shape: any, info: TLResizeInfo<any>) {
    return resizeBox(shape, info)
  }

  component(shape: BookmarkShape) {
    return (
      <HTMLContainer
        style={{ background: '#e3f2fd', borderRadius: 8, padding: 12,
                 width: '100%', height: '100%', pointerEvents: 'all' }}>
        <a href={shape.props.url} style={{ fontSize: 14, color: '#1565c0' }}>
          🔗 {shape.props.title}
        </a>
      </HTMLContainer>
    )
  }

  getIndicatorPath(shape: BookmarkShape) {
    const p = new Path2D(); p.rect(0, 0, shape.props.w, shape.props.h); return p
  }
}
```

### Step 3：注册到 customShapeUtils 数组

```ts
const customShapeUtils = [NoteShapeUtil, ImageShapeUtil, FileShapeUtil, BookmarkShapeUtil]
```

### Step 4：如果有新的数据来源，处理物品创建

在 `addItemToCanvas()` 中新增分支：

```ts
} else if (item.kind === 'bookmark') {
  editor.createShape<BookmarkShape>({
    id, type: BOOKMARK_TYPE, x, y,
    props: { url: item.url, title: item.title, w: 280, h: 70 },
  })
```

### Step 5：在主进程 index.ts 中处理物品

在 `processItem()` 中添加 `CanvasItem` 的 kind，在 `setupIPC()` / `sendToCanvas()` 中确保传递。

### Step 6：构建

```bash
npm run build:canvas
```

---

## 右键菜单系统原理

使用 **tldraw 原生右键菜单**，通过 `components.ContextMenu` 覆写。

```
<Tldraw components={{ ContextMenu: CustomContextMenu }} />

CustomContextMenu
  └── <DefaultContextMenu>           ← 来自 tldraw，负责 Canvas 触发区域 + radix-ui Portal 定位
        ├── <DefaultContextMenuContent />   ← 标准菜单（剪切/复制/粘贴/排列…）
        └── <StagingMenuItems />           ← 我们注入的自定义菜单组
              └── useEditor().getSelectedShapes()
                  └── 筛选出 staging-note / staging-image / staging-file
                      ├── <TldrawUiMenuGroup id="staging-actions">
                      │     ├── <TldrawUiMenuItem id="copy-..." label="复制…" onSelect={...} />
                      │     ├── <TldrawUiMenuItem id="open-file" label="打开文件" />
                      │     └── <TldrawUiMenuItem id="delete-custom" label="删除" />
```

**核心要点**：
- `DefaultContextMenu` 接受 `children`，传入 children 会替换其默认内容（我们传 `DefaultContextMenuContent` + 自己的 `<StagingMenuItems />`）
- `TldrawUiMenuGroup` / `TldrawUiMenuItem` 是 tldraw 的菜单原语，内部走 radix-ui 的 `<ContextMenu.Item>`，自动获得：键盘导航、焦点管理、关闭行为
- `StagingMenuItems` 内的 `useEditor()` 是响应式的 — 选中变化时自动重渲染，菜单项根据当前选中 shape 类型动态切换

---

## 快捷键处理

### Ctrl+C（复制自定义 shape 到系统剪贴板）

在 `CanvasInternals` 中注册 `copy` 事件的 capture phase 监听。逻辑：

- 如果选中的 shape **全部**是自定义类型（staging-note/image/file）→ 拦截事件，复制到系统剪贴板
- 如果选中了任何 tldraw 原生 shape → **放行**，让 tldraw 处理（用于 tldraw 内部复制粘贴）

```ts
document.addEventListener('copy', (e) => {
  // 判断选中是否全是自定义 shape
  // 是 → preventDefault + 写入系统剪贴板
  // 否 → 不干预
}, true)
```

### Ctrl+V（粘贴图片到画布）

类似原理，paste 事件的 capture phase：检查剪贴板是否含图片 → 如果是，通过 IPC 保存到暂存目录 → 创建 staging-image shape。

---

## 修改指南（常见需求 → 去哪里改）

| 需求 | 文件 | 位置 |
|------|------|------|
| 改便签颜色 | canvas-app.tsx | `NoteShapeUtil.component` 的 `style={{ background: '#fff9c4' }}` |
| 改画布窗口标题 | index.ts | `BrowserWindow({ title: '暂存画布' })` |
| 改画布窗口默认大小 | index.ts | `BrowserWindow({ width: 1400, height: 900 })` |
| 改自动保存间隔 | canvas-app.tsx | `setTimeout(doSave, 500)` — 改 500 |
| 添加新的右键菜单项 | canvas-app.tsx | `StagingMenuItems` 函数中按 shape 类型添加 `<TldrawUiMenuItem>` |
| 添加新的快捷键 | canvas-app.tsx | `CanvasInternals` 中的 `useEffect`，`addEventListener` |
| 修改拖放后的提示文字 | index.ts | `ctx.toast('已贴入画布...')` |
| 改暂存目录路径 | index.ts | `STAGING_DIR` 常量 |
| 阻止特定工具出现在工具栏 | canvas-app.tsx | 给 `<Tldraw>` 加 `components` prop 覆写 `Toolbar` |
| 修改 shape 默认大小 | canvas-app.tsx | 各 ShapeUtil 的 `getDefaultProps()` |
| 改滚轮行为 | canvas-app.tsx | `cameraOptions.wheelBehavior`（'zoom' / 'pan'） |

---

## 调试

- **画布 JS 错误**：在 BrowserWindow 中按 `Ctrl+Shift+I` 打开 DevTools
- **主进程日志**：`console.error('[staging-plugin] ...')` 输出到 Asuka 控制台
- **画布状态 JSON**：查看 `~/.asuka/data/staging-plugin/canvas-state.json`
- **暂存文件**：`~/.asuka/data/staging-plugin/` 目录下的所有文件
- **IPC 通信排查**：在 `index.ts` 的 IPC handler 和 `canvas-preload.js` 中加 console.log

---

## IPC 协议表

所有跨进程通信通过 `canvas-preload.js` 的 `contextBridge` 暴露为 `window.asukaCanvas`。

| 通道 | 调用方 | 参数 | 返回值 | 用途 |
|------|--------|------|--------|------|
| `canvas:getState` | renderer | 无 | `string \| null` | 读 canvas-state.json |
| `canvas:saveState` | renderer | `state: string`（JSON） | `void` | 写 canvas-state.json |
| `canvas:openFile` | renderer | `filePath: string` | `void` | shell.openPath |
| `canvas:copyToClipboard` | renderer | `type: string, data: string` | `void` | 写系统剪贴板 |
| `canvas:saveImage` | renderer | `data: number[]`（Uint8Array）| `string` | 存图片到暂存目录，返回路径 |
| `canvas:items-added` | **main → renderer** | `items: CanvasItem[]` | — | 通知画布有新物品 |
| `canvas:save-and-close` | **main → renderer** | 无 | — | 通知画布保存后关闭 |
| `canvas:close-window` | renderer → main | 无 | — | 画布保存完，主进程 destroy 窗口 |

`canvas:copyToClipboard` 的 `type` 取值：
- `'text'` — `data` 为文本内容，调用 `clipboard.writeText`
- `'image'` — `data` 为图片文件路径，调用 `nativeImage.createFromPath` + `clipboard.writeImage`
- `'file'` — `data` 为文件路径，作为文本复制

---

## 窗口管理细节

`index.ts` 中 `getOrCreateCanvas()` 保证单例：

- 如果窗口存在且未销毁 → `show()` + `focus()`
- 否则 → 创建 1400×900 BrowserWindow，加载 `canvas.html`
- `webSecurity: false` 允许 `<img>` 用 `file://` 协议加载本地图片
- `contextIsolation: true` → 渲染进程无法直接访问 Node.js，必须通过 preload 的 `contextBridge`
- 用户点关闭按钮时 → `e.preventDefault()` → 发 `save-and-close` → 画布保存完 → 发 `close-window` → `destroy()`
- 画布未加载完时收到的物品存入 `pendingItems[]`，`did-finish-load` 后补发

---

## 数据持久化

- 数据文件：`~/.asuka/data/staging-plugin/canvas-state.json`
- 格式：`{ "document": {...}, "session": {...} }`（tldraw StoreSnapshot）
- 触发保存：
  1. 每次编辑后 **debounce 500ms**（`editor.store.listen` → `setTimeout(doSave, 500)`）
  2. 关闭画布窗口时 **强制保存**（`canvas:save-and-close` → `await doSave`）
  3. 插件 `onDeactivate` 时同样触发
- 加载：`onMount` 中调用 `asuka.getState()` → `JSON.parse` → `loadSnapshot(editor.store, state)`
- **图片不嵌入 JSON**：`canvas-state.json` 中只存 `filePath` 引用字符串，图片实体在暂存目录下

---

## 注意事项

1. **构建产物**：`canvas-bundle.js` 是生成文件，**不要手动编辑**。改 `canvas-app.tsx` 后跑 `npm run build:canvas`
2. **图片文件依赖**：图片 shape 引用文件路径而非 base64。如果图片文件被删除/移动，画布上显示"图片已丢失"
3. **自定义 shape 的 Ctrl+C 互斥**：只有**全部选中**都是自定义 shape 时才写系统剪贴板，否则 tldraw 原生 copy 照常
4. **HTML 内容降级**：拖放/粘贴 HTML 片段时视为纯文本（存入 text 便签），不渲染 HTML
5. **重复文件名**：图片/文件复制到暂存目录时直接 `copyFileSync`，同名会发生覆盖
6. **`__dirname`**：在 Asuka 运行时解析为插件目录 `~/.asuka/plugins/staging-plugin/`，因此 `join(__dirname, 'canvas.html')` 正确指向插件自身的 HTML
7. **esbuild 缓存**：esbuild 无持久化缓存，每次构建都是全量。1.6MB 产物冷构建 ~140ms
