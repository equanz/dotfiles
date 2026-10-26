const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { activateWith } = require('../src/activate');
const { createBufferCommands } = require('../src/commands/buffers');
const { createFileCommands, fileEntries } = require('../src/commands/files');
const { createKeymapCommands } = require('../src/commands/keymap');
const { createMarkdownCommands } = require('../src/commands/markdown');
const { createMemoCommands, memoItems, newMemoPath } = require('../src/commands/memo');
const { createProjectCommands } = require('../src/commands/projects');
const { directoryInput, isExplicitPathInput, pathFromInput } = require('../src/lib/paths');
const { pathPickerItems } = require('../src/lib/path-picker');
const { readProjects, writeProjects } = require('../src/lib/project-store');

async function waitFor(predicate, message) {
    const deadline = Date.now() + 1000;
    while (!predicate()) {
        if (Date.now() >= deadline) throw new Error(message);
        await new Promise((resolve) => setImmediate(resolve));
    }
}

function createMemoHarness(root) {
    const deleted = [];
    const contexts = [];
    const executed = [];
    const information = [];
    const errors = [];
    const inputBoxes = [];
    let quickPick;
    let showCount = 0;
    const vscode = {
        Uri: { file: (fsPath) => ({ scheme: 'file', fsPath, toString: () => fsPath }) },
        ViewColumn: { Active: 1 },
        commands: { executeCommand: async (...args) => { executed.push(args); if (args[0] === 'setContext') contexts.push(args.slice(1)); } },
        workspace: {
            textDocuments: [],
            fs: { delete: async (uri, options) => { deleted.push({ uri, options }); await fs.promises.unlink(uri.fsPath); } }
        },
        window: {
            createQuickPick: () => {
                const events = {};
                quickPick = {
                    activeItems: [], items: [], value: '', visible: false,
                    onDidAccept: (callback) => { events.accept = callback; },
                    onDidHide: (callback) => { events.hide = callback; },
                    accept: () => events.accept?.(),
                    show: () => { quickPick.visible = true; showCount += 1; },
                    hide: () => { quickPick.visible = false; events.hide?.(); },
                    dispose: () => { quickPick.disposed = true; }
                };
                return quickPick;
            },
            createInputBox: () => {
                const events = {};
                const inputBox = {
                    value: '', visible: false,
                    onDidChangeValue: (callback) => { events.change = callback; },
                    onDidAccept: (callback) => { events.accept = callback; },
                    onDidHide: (callback) => { events.hide = callback; },
                    accept: () => events.accept?.(),
                    change: (value) => events.change?.(value),
                    show: () => { inputBox.visible = true; },
                    hide: () => { inputBox.visible = false; events.hide?.(); },
                    dispose: () => { inputBox.disposed = true; }
                };
                inputBoxes.push(inputBox);
                return inputBox;
            },
            showInformationMessage: (message) => { information.push(message); },
            showErrorMessage: (message) => { errors.push(message); }
        }
    };
    return {
        commands: createMemoCommands(vscode, root),
        vscode,
        deleted,
        contexts,
        executed,
        information,
        errors,
        inputBoxes,
        get quickPick() { return quickPick; },
        get showCount() { return showCount; }
    };
}

test('startup closes the auxiliary bar', async () => {
    const executed = [];
    const vscode = {
        commands: {
            executeCommand: async (command) => { executed.push(command); },
            registerCommand: () => ({ dispose() {} })
        },
        window: {
            activeTextEditor: undefined,
            onDidChangeActiveTextEditor: () => ({ dispose() {} }),
            tabGroups: { all: [] }
        }
    };
    const context = { subscriptions: [] };
    await activateWith(vscode, context);
    assert.ok(executed.includes('workbench.action.closeAuxiliaryBar'));
});

test('Explorer keymap lists Explorer actions instead of unrelated project actions', async () => {
    let shown;
    const vscode = {
        commands: { executeCommand: async () => undefined },
        window: {
            showQuickPick: async (items) => { shown = items; return undefined; }
        }
    };
    await createKeymapCommands(vscode)['equanz.keymap.showExplorer']();
    assert.ok(shown.some((item) => item.command === 'list.select'));
    assert.ok(shown.some((item) => item.command === 'renameFile'));
    assert.ok(shown.some((item) => item.command === 'equanz.explorer.moveToTrash'));
    assert.ok(!shown.some((item) => item.command === 'equanz.project.add'));
});

test('path minibuffer helpers preserve explicit paths and directory input', () => {
    assert.equal(isExplicitPathInput('pulsar'), false);
    assert.equal(isExplicitPathInput('pulsar/'), true);
    assert.equal(pathFromInput('child', '/tmp/base'), path.resolve('/tmp/base/child'));
    assert.equal(directoryInput('/tmp/base'), `${path.resolve('/tmp/base')}${path.sep}`);
});

test('file picker inventory is immediate children only', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-file-picker-'));
    try {
        await fs.promises.mkdir(path.join(root, 'directory'));
        await fs.promises.mkdir(path.join(root, 'directory', 'nested'));
        await fs.promises.writeFile(path.join(root, 'file.txt'), 'x');
        const items = await fileEntries(root);
        assert.deepEqual(items.map((item) => item.path), [path.join(root, 'directory'), path.join(root, 'file.txt')]);
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('file picker opens typed existing paths with disk casing and keeps symlink paths', async (t) => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-file-picker-case-'));
    let quickPick;
    const callbacks = {};
    const opened = [];
    const untitled = [];
    const vscode = {
        Uri: { file: (fsPath) => ({ fsPath, with: (options) => ({ fsPath, scheme: options.scheme }) }) },
        ViewColumn: { Active: 1 },
        commands: { executeCommand: async (...args) => { opened.push(args); } },
        workspace: {
            workspaceFolders: undefined,
            openTextDocument: async (uri) => { untitled.push(uri); return { uri }; }
        },
        window: {
            activeTextEditor: { document: { uri: { scheme: 'file', fsPath: path.join(root, 'current.hs') } } },
            createQuickPick: () => {
                quickPick = {
                    activeItems: [], items: [], value: '', busy: false,
                    onDidAccept: (callback) => { callbacks.accept = callback; },
                    onDidChangeValue: (callback) => { callbacks.change = callback; },
                    onDidHide: (callback) => { callbacks.hide = callback; },
                    show() {}, hide() { callbacks.hide(); }, dispose() {}
                };
                return quickPick;
            },
            showTextDocument: async () => undefined
        },
        QuickPickItemKind: { Separator: -1 }
    };
    try {
        const actualDirectory = path.join(root, 'ActualDirectory');
        const aliasDirectory = path.join(root, 'DirectoryAlias');
        await fs.promises.mkdir(actualDirectory);
        await fs.promises.writeFile(path.join(actualDirectory, 'IMP.hs'), 'module IMP where\n');
        await fs.promises.writeFile(path.join(actualDirectory, 'Other.hs'), 'module Other where\n');
        try { await fs.promises.symlink(actualDirectory, aliasDirectory, 'dir'); }
        catch (error) { t.skip(`symlinks unavailable: ${error.message}`); return; }

        const typedPath = path.join(root, 'directoryalias', 'imp.hs');
        try { await fs.promises.stat(typedPath); }
        catch { t.skip('filesystem does not resolve path components case-insensitively'); return; }

        const findFile = createFileCommands(vscode)['equanz.file.find'];
        const pending = findFile();
        await waitFor(() => quickPick.items.length === 2, 'file picker did not finish its initial inventory');
        quickPick.value = typedPath;
        quickPick.activeItems = [{ action: 'file', path: path.join(actualDirectory, 'Other.hs') }];
        await callbacks.accept();
        await pending;

        let opens = opened.filter(([command]) => command === 'vscode.open');
        const open = opens[0];
        assert.equal(open[1].fsPath, path.join(aliasDirectory, 'IMP.hs'));
        assert.equal(await fs.promises.realpath(open[1].fsPath), await fs.promises.realpath(path.join(actualDirectory, 'IMP.hs')));

        const nextPending = findFile();
        await waitFor(() => quickPick.items.length === 2, 'file picker did not finish its next inventory');
        quickPick.value = `${path.join(root, 'directoryalias')}${path.sep}`;
        await callbacks.change(quickPick.value);
        assert.deepEqual(quickPick.items.map((item) => item.label), ['IMP.hs', 'Other.hs']);
        quickPick.activeItems = [quickPick.items.find((item) => item.label === 'IMP.hs')];
        await callbacks.accept();
        await nextPending;

        opens = opened.filter(([command]) => command === 'vscode.open');
        assert.equal(opens[1][1].fsPath, path.join(aliasDirectory, 'IMP.hs'));

        const createPending = findFile();
        await waitFor(() => quickPick.items.length === 2, 'file picker did not finish its create inventory');
        quickPick.value = path.join(root, 'directoryalias', 'NewNote.md');
        quickPick.activeItems = [];
        await callbacks.accept();
        await createPending;
        assert.deepEqual(untitled, [{
            fsPath: path.join(aliasDirectory, 'NewNote.md'), scheme: 'untitled'
        }]);
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('path picker ranks filename subsequences and keeps the path tail visible', () => {
    const root = '/tmp/very/long/directory';
    const items = ['pulsar-client-node', 'pulsar', 'other'].map((name) => ({
        label: path.join(root, name), path: path.join(root, name), action: 'file'
    }));
    const filtered = pathPickerItems(items, `${root}/plsr`, root);
    assert.deepEqual(filtered.map((item) => item.label), ['pulsar', 'pulsar-client-node']);
    assert.ok(filtered.every((item) => item.alwaysShow));
    assert.deepEqual(pathPickerItems(items, `${root}/pulsar`, root).map((item) => item.label), [
        'pulsar', 'pulsar-client-node'
    ]);
    const mixed = pathPickerItems([
        { path: path.join(root, 'source'), action: 'directory' },
        { path: path.join(root, 'source.txt'), action: 'file' }
    ], `${root}/source`, root);
    assert.deepEqual(mixed.map(({ label, path: itemPath }) => [label, itemPath]), [
        ['source/', path.join(root, 'source')],
        ['source.txt', path.join(root, 'source.txt')]
    ]);
});

test('file picker commits a typed directory only after slash', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-file-picker-slash-'));
    let quickPick;
    const callbacks = {};
    const vscode = {
        commands: { executeCommand: async () => undefined },
        workspace: { workspaceFolders: undefined },
        window: {
            activeTextEditor: undefined,
            createQuickPick: () => {
                quickPick = {
                    activeItems: [], items: [], value: '', busy: false,
                    onDidAccept: (callback) => { callbacks.accept = callback; },
                    onDidChangeValue: (callback) => { callbacks.change = callback; },
                    onDidHide: (callback) => { callbacks.hide = callback; },
                    show() {}, hide() { callbacks.hide(); }, dispose() {}
                };
                return quickPick;
            }
        },
        QuickPickItemKind: { Separator: -1 }
    };
    try {
        await fs.promises.mkdir(path.join(root, 'pulsar'));
        await fs.promises.writeFile(path.join(root, 'pulsar', 'child.txt'), 'x');
        await fs.promises.mkdir(path.join(root, 'pulsar-client-node'));
        await fs.promises.mkdir(path.join(root, '.hidden'));
        vscode.window.activeTextEditor = { document: { uri: { scheme: 'file', fsPath: path.join(root, 'current.txt') } } };
        const commands = createFileCommands(vscode);
        const pending = commands['equanz.file.find']();
        await waitFor(() => quickPick.items.length === 3, 'file picker did not finish its initial inventory');
        assert.deepEqual(quickPick.items.map((item) => item.label), ['.hidden/', 'pulsar/', 'pulsar-client-node/']);
        quickPick.value = path.join(root, 'pulsar');
        await callbacks.change(quickPick.value);
        assert.deepEqual(quickPick.items.map((item) => item.path), [path.join(root, 'pulsar'), path.join(root, 'pulsar-client-node')]);
        quickPick.value = `${root}${path.sep}.`;
        await callbacks.change(quickPick.value);
        assert.deepEqual(quickPick.items.map((item) => item.label), ['.hidden/']);
        quickPick.value = `${path.join(root, 'pulsar')}${path.sep}`;
        await callbacks.change(quickPick.value);
        assert.deepEqual(quickPick.items.map((item) => item.path), [path.join(root, 'pulsar', 'child.txt')]);
        quickPick.value = path.join(root, 'pulsar');
        await callbacks.change(quickPick.value);
        assert.deepEqual(quickPick.items.map((item) => item.path), [path.join(root, 'pulsar'), path.join(root, 'pulsar-client-node')]);
        quickPick.hide();
        await pending;
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('project picker uses the same slash commit and trailing slash rollback', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-project-picker-'));
    let quickPick;
    let nameInput;
    const callbacks = {};
    const vscode = {
        commands: { executeCommand: async () => undefined },
        workspace: { getConfiguration: () => ({ get: () => undefined }) },
        window: {
            createQuickPick: () => {
                quickPick = {
                    activeItems: [], items: [], value: '', busy: false,
                    onDidAccept: (callback) => { callbacks.accept = callback; },
                    onDidChangeValue: (callback) => { callbacks.change = callback; },
                    onDidHide: (callback) => { callbacks.hide = callback; },
                    show() {}, hide() { callbacks.hide(); }, dispose() {}
                };
                return quickPick;
            },
            showErrorMessage() {}, showInformationMessage() {},
            showInputBox: async (options) => { nameInput = options; return undefined; }
        },
        QuickPickItemKind: { Separator: -1 }
    };
    try {
        await fs.promises.mkdir(path.join(root, 'project'));
        await fs.promises.mkdir(path.join(root, 'project', 'child'));
        await fs.promises.mkdir(path.join(root, 'project', '.hidden'));
        await fs.promises.mkdir(path.join(root, 'project-other'));
        const commands = createProjectCommands(vscode);
        const pending = commands['equanz.project.add']();
        quickPick.value = `${path.join(root, 'project')}${path.sep}`;
        await callbacks.change(quickPick.value);
        assert.ok(quickPick.items.some((item) => item.path === path.join(root, 'project', 'child')));
        quickPick.value = path.join(root, 'project');
        await callbacks.change(quickPick.value);
        assert.ok(quickPick.items.some((item) => item.path === path.join(root, 'project')));
        assert.ok(quickPick.items.some((item) => item.path === path.join(root, 'project-other')));
        quickPick.activeItems = [quickPick.items.find((item) => item.path === path.join(root, 'project'))];
        await commands['equanz.project.enterDirectory']();
        assert.equal(quickPick.value, `${path.join(root, 'project')}${path.sep}`);
        assert.ok(quickPick.items.some((item) => item.path === path.join(root, 'project', 'child')));
        quickPick.value = `${path.join(root, 'project')}${path.sep}.`;
        await callbacks.change(quickPick.value);
        assert.deepEqual(quickPick.items.map((item) => item.label), ['.hidden/']);
        await commands['equanz.project.parentDirectory']();
        assert.equal(quickPick.value, `${root}${path.sep}`);
        assert.ok(quickPick.items.some((item) => item.path === path.join(root, 'project-other')));
        quickPick.activeItems = [quickPick.items.find((item) => item.path === path.join(root, 'project'))];
        quickPick.value = path.join(root, 'project-other');
        await callbacks.accept();
        await pending;
        assert.equal(nameInput.value, 'project');
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('project menu switches the current window and can open a new window', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-project-switch-'));
    const opened = [];
    const vscode = {
        Uri: { file: (value) => ({ fsPath: value }) },
        commands: { executeCommand: async (...args) => { opened.push(args); } },
        workspace: { getConfiguration: () => ({ get: () => root }) },
        window: {
            showQuickPick: async (items, options) => {
                assert.equal(items.length, 1);
                assert.equal(options.matchOnDescription, true);
                assert.equal(options.matchOnDetail, true);
                return items[0];
            }
        }
    };
    try {
        await writeProjects(path.join(root, 'projects.json'), [
            { name: 'project', rootPath: path.join(root, 'project'), enabled: true }
        ]);
        const commands = createProjectCommands(vscode);
        await commands['equanz.project.switchFromMenu']();
        await commands['equanz.project.newWindowFromMenu']();
        assert.deepEqual(opened, [
            ['vscode.openFolder', { fsPath: path.join(root, 'project') }, { forceReuseWindow: true }],
            ['vscode.openFolder', { fsPath: path.join(root, 'project') }, { forceNewWindow: true }]
        ]);
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('project picker cancellation does not open a folder', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-project-cancel-'));
    const opened = [];
    const vscode = {
        commands: { executeCommand: async (...args) => { opened.push(args); } },
        workspace: { getConfiguration: () => ({ get: () => root }) },
        window: { showQuickPick: async () => undefined }
    };
    try {
        await writeProjects(path.join(root, 'projects.json'), [
            { name: 'project', rootPath: path.join(root, 'project'), enabled: true }
        ]);
        const commands = createProjectCommands(vscode);
        await commands['equanz.project.switchFromMenu']();
        await commands['equanz.project.newWindowFromMenu']();
        assert.deepEqual(opened, []);
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('C-x k closes clean tabs and uses y/n only for dirty tabs', async () => {
    const executed = [];
    const closed = [];
    const callbacks = {};
    const tab = { label: 'draft.txt', isDirty: false };
    const group = { activeTab: tab };
    const vscode = {
        commands: { executeCommand: async (id, value) => { executed.push([id, value]); } },
        window: {
            tabGroups: { activeTabGroup: group, close: async (target) => { closed.push(target); return true; } },
            createInputBox: () => ({
                value: '',
                onDidChangeValue: (callback) => { callbacks.change = callback; },
                onDidAccept: (callback) => { callbacks.accept = callback; },
                onDidHide: (callback) => { callbacks.hide = callback; },
                show() {}, hide() { callbacks.hide(); }, dispose() {}
            })
        }
    };
    const { commands } = createBufferCommands(vscode);
    await commands['equanz.buffer.kill']();
    assert.deepEqual(closed, [tab]);

    tab.isDirty = true;
    await commands['equanz.buffer.kill']();
    commands['equanz.buffer.cancelKill']();
    assert.equal(executed.filter(([id]) => id === 'workbench.action.revertAndCloseActiveEditor').length, 0);

    await commands['equanz.buffer.kill']();
    commands['equanz.buffer.confirmKill']();
    assert.equal(executed.filter(([id]) => id === 'workbench.action.revertAndCloseActiveEditor').length, 1);
    assert.deepEqual(closed, [tab]);
});

test('C-x b distinguishes and reopens Markdown source and full preview buffers', async () => {
    class Uri {
        constructor(value) { this.value = value; this.scheme = 'file'; this.fsPath = value; }
        toString() { return this.value; }
    }
    const uri = new Uri('/tmp/example.md');
    const commands = [];
    let items;
    const vscode = {
        Uri,
        ViewColumn: { Active: 1 },
        commands: { executeCommand: async (...args) => { commands.push(args); } },
        window: {
            tabGroups: {
                all: [{
                    tabs: [
                        { label: 'example.md', input: { uri } },
                        { label: 'example.md', input: { uri, viewType: 'vscode.markdown.preview.editor' } }
                    ]
                }]
            },
            showQuickPick: async (candidates) => {
                items = candidates;
                return candidates.find((candidate) => candidate.viewType === 'vscode.markdown.preview.editor');
            }
        }
    };
    const { commands: bufferCommands } = createBufferCommands(vscode);
    await bufferCommands['equanz.buffer.switch']();
    assert.deepEqual(items.map((item) => item.label), ['example.md', 'Preview example.md']);
    assert.deepEqual(commands, [[
        'vscode.openWith', uri, 'vscode.markdown.preview.editor',
        { viewColumn: 1, preserveFocus: false, preview: false }
    ]]);
});

test('C-c v opens a side preview and restores source-editor focus', async () => {
    const executed = [];
    const vscode = {
        commands: { executeCommand: async (id) => { executed.push(id); } }
    };
    await createMarkdownCommands(vscode)['equanz.markdown.previewToSide']();
    assert.deepEqual(executed, [
        'markdown.showPreviewToSide',
        'workbench.action.focusPreviousGroup'
    ]);
});

test('project store round-trips registrations', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-project-store-'));
    const target = path.join(root, 'projects.json');
    try {
        const projects = [{ name: 'example', rootPath: '$home/example', tags: [], enabled: true }];
        await writeProjects(target, projects);
        assert.deepEqual(await readProjects(target), projects);
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('memo inventory and names stay inside the memo directory and skip symlinks', async () => {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-memo-paths-')));
    const outside = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-memo-outside-')));
    try {
        await fs.promises.mkdir(path.join(root, 'nested'));
        await fs.promises.writeFile(path.join(root, 'nested', 'draft.md'), 'memo');
        await fs.promises.writeFile(path.join(root, 'readme.txt'), 'not a memo');
        await fs.promises.writeFile(path.join(outside, 'outside.md'), 'outside');
        await fs.promises.symlink(path.join(outside, 'outside.md'), path.join(root, 'linked.md'));
        await fs.promises.symlink(outside, path.join(root, 'linked-directory'));
        const items = await memoItems(root, root);
        assert.deepEqual(items.map((item) => item.path), [path.join(root, 'nested', 'draft.md')]);
        assert.equal(newMemoPath('../outside.md', root), undefined);
        assert.equal(newMemoPath('/tmp/outside.md', root), undefined);
        assert.equal(newMemoPath('nested/new', root), path.join(root, 'nested', 'new.md'));
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
        await fs.promises.rm(outside, { recursive: true, force: true });
    }
});

test('memo picker opens existing files and creates relative Markdown memos', async () => {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-memo-open-')));
    const existing = path.join(root, 'existing.md');
    const created = path.join(root, 'nested', 'new.md');
    try {
        await fs.promises.writeFile(existing, 'memo');
        const openExisting = createMemoHarness(root);
        const existingPicker = openExisting.commands['equanz.memo.open']();
        await waitFor(() => openExisting.showCount === 1, 'memo picker did not open');
        openExisting.quickPick.activeItems = openExisting.quickPick.items.filter((item) => item.path === existing);
        openExisting.quickPick.accept();
        await existingPicker;
        const existingOpen = openExisting.executed.find(([command]) => command === 'vscode.open');
        assert.equal(existingOpen[1].fsPath, existing);

        const createNew = createMemoHarness(root);
        const newPicker = createNew.commands['equanz.memo.open']();
        await waitFor(() => createNew.showCount === 1, 'memo picker did not open');
        createNew.quickPick.value = 'nested/new';
        createNew.quickPick.accept();
        await newPicker;
        assert.equal(await fs.promises.readFile(created, 'utf8'), '');
        const newOpen = createNew.executed.find(([command]) => command === 'vscode.open');
        assert.equal(newOpen[1].fsPath, created);
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('memo deletion uses Trash and keeps the picker alive with the query after refresh', async () => {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-memo-trash-')));
    const target = path.join(root, 'draft.md');
    try {
        await fs.promises.writeFile(target, 'memo');
        const harness = createMemoHarness(root);
        let finished = false;
        const pending = harness.commands['equanz.memo.open']().then(() => { finished = true; });
        await waitFor(() => harness.showCount === 1, 'memo picker did not open');
        harness.quickPick.value = 'draft';
        harness.quickPick.activeItems = harness.quickPick.items.filter((item) => item.path === target);
        await harness.commands['equanz.memo.delete']();
        await waitFor(() => harness.inputBoxes.length === 1, 'memo Trash prompt did not open');
        assert.equal(harness.quickPick.visible, false);
        assert.deepEqual(harness.contexts.slice(-2), [['equanz.memoPicker', false], ['equanz.memoDeleteConfirm', true]]);
        harness.inputBoxes[0].value = 'y';
        harness.inputBoxes[0].accept();
        await waitFor(() => harness.showCount === 2, 'memo picker did not resume after deletion');
        assert.equal(finished, false);
        assert.equal(harness.quickPick.value, 'draft');
        assert.equal(harness.deleted.length, 1);
        assert.equal(harness.deleted[0].uri.fsPath, target);
        assert.deepEqual(harness.deleted[0].options, { useTrash: true });
        await assert.rejects(fs.promises.lstat(target), { code: 'ENOENT' });
        harness.quickPick.hide();
        await pending;
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('memo deletion cancellation with n or C-g restores the filtered picker', async () => {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-memo-cancel-')));
    const target = path.join(root, 'draft.md');
    try {
        await fs.promises.writeFile(target, 'memo');
        const harness = createMemoHarness(root);
        const pending = harness.commands['equanz.memo.open']();
        await waitFor(() => harness.showCount === 1, 'memo picker did not open');
        harness.quickPick.value = 'draft';
        harness.quickPick.activeItems = harness.quickPick.items.filter((item) => item.path === target);
        await harness.commands['equanz.memo.delete']();
        await waitFor(() => harness.inputBoxes.length === 1, 'memo Trash prompt did not open');
        harness.inputBoxes[0].value = 'n';
        harness.inputBoxes[0].accept();
        await waitFor(() => harness.showCount === 2, 'memo picker did not resume after n');
        assert.equal(harness.quickPick.value, 'draft');
        harness.quickPick.activeItems = harness.quickPick.items.filter((item) => item.path === target);
        await harness.commands['equanz.memo.delete']();
        await waitFor(() => harness.inputBoxes.length === 2, 'second memo Trash prompt did not open');
        harness.commands['equanz.memo.cancelDelete']();
        await waitFor(() => harness.showCount === 3, 'memo picker did not resume after C-g');
        await fs.promises.access(target);
        assert.deepEqual(harness.deleted, []);
        harness.quickPick.hide();
        await pending;
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
    }
});

test('memo deletion refuses dirty buffers and paths whose parent became a symlink', async () => {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-memo-refuse-')));
    const outside = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'equanz-memo-refuse-outside-')));
    const directory = path.join(root, 'nested');
    const target = path.join(directory, 'draft.md');
    try {
        await fs.promises.mkdir(directory);
        await fs.promises.writeFile(target, 'memo');
        const dirty = createMemoHarness(root);
        dirty.vscode.workspace.textDocuments.push({
            isDirty: true, uri: { scheme: 'file', fsPath: target }
        });
        const dirtyPicker = dirty.commands['equanz.memo.open']();
        await waitFor(() => dirty.showCount === 1, 'memo picker did not open');
        dirty.quickPick.activeItems = dirty.quickPick.items.filter((item) => item.path === target);
        await dirty.commands['equanz.memo.delete']();
        assert.equal(dirty.inputBoxes.length, 0);
        assert.match(dirty.information[0], /Save or discard/);
        dirty.quickPick.hide();
        await dirtyPicker;

        const boundary = createMemoHarness(root);
        const boundaryPicker = boundary.commands['equanz.memo.open']();
        await waitFor(() => boundary.showCount === 1, 'memo picker did not open');
        boundary.quickPick.activeItems = boundary.quickPick.items.filter((item) => item.path === target);
        await fs.promises.writeFile(path.join(outside, 'draft.md'), 'outside');
        await fs.promises.rename(directory, `${directory}-old`);
        await fs.promises.symlink(outside, directory);
        await boundary.commands['equanz.memo.delete']();
        assert.equal(boundary.inputBoxes.length, 0);
        assert.match(boundary.information[0], /symlinks/);
        await fs.promises.access(path.join(outside, 'draft.md'));
        assert.deepEqual(boundary.deleted, []);
        boundary.quickPick.hide();
        await boundaryPicker;
    } finally {
        await fs.promises.rm(root, { recursive: true, force: true });
        await fs.promises.rm(outside, { recursive: true, force: true });
    }
});
