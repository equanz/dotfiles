const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { enableFuzzyMatching, setContext } = require('../lib/quick-input');

function isInside(root, candidate) {
    const relative = path.relative(root, candidate);
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function memoItems(directory, root) {
    if (directory !== root && !isInside(root, directory)) return [];
    let directoryMetadata;
    try { directoryMetadata = await fs.promises.lstat(directory); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (!directoryMetadata.isDirectory() || directoryMetadata.isSymbolicLink() || await fs.promises.realpath(directory) !== directory) return [];
    const items = [];
    for (const entry of await fs.promises.readdir(directory, { withFileTypes: true })) {
        const candidate = path.join(directory, entry.name);
        let metadata;
        try { metadata = await fs.promises.lstat(candidate); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        if (metadata.isSymbolicLink()) continue;
        if (metadata.isDirectory()) items.push(...await memoItems(candidate, root));
        if (metadata.isFile() && path.extname(entry.name).toLowerCase() === '.md' && await fs.promises.realpath(candidate) === candidate) {
            items.push({ label: path.basename(entry.name, path.extname(entry.name)), description: path.relative(root, candidate), path: candidate });
        }
    }
    return items;
}

function newMemoPath(value, root) {
    const input = value.trim();
    if (!input || path.isAbsolute(input)) return undefined;
    const extension = path.extname(input);
    if (extension && extension.toLowerCase() !== '.md') return undefined;
    const candidate = path.resolve(root, extension ? input : `${input}.md`);
    return isInside(root, candidate) ? candidate : undefined;
}

async function assertMemoRoot(rootPath, root) {
    const metadata = await fs.promises.lstat(rootPath);
    if (!metadata.isDirectory() || metadata.isSymbolicLink() || await fs.promises.realpath(rootPath) !== root) {
        throw new Error('Memo root must remain a directory.');
    }
}

async function validateMemo(target, rootPath, root) {
    const resolved = path.resolve(target);
    if (!isInside(root, resolved) || path.extname(resolved).toLowerCase() !== '.md') {
        throw new Error('Select a Markdown memo inside ~/Documents/memo.');
    }
    await assertMemoRoot(rootPath, root);
    const relative = path.relative(root, resolved).split(path.sep);
    let parent = root;
    for (const part of relative.slice(0, -1)) {
        parent = path.join(parent, part);
        const metadata = await fs.promises.lstat(parent);
        if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error('Memo path must not contain symlinks.');
    }
    const metadata = await fs.promises.lstat(resolved);
    if (!metadata.isFile() || metadata.isSymbolicLink() || await fs.promises.realpath(resolved) !== resolved) {
        throw new Error('Memo must be a regular Markdown file inside ~/Documents/memo.');
    }
    return resolved;
}

async function createMemoFile(target, rootPath, root) {
    await assertMemoRoot(rootPath, root);
    const relative = path.relative(root, target);
    if (!isInside(root, target)) throw new Error('Use a relative Markdown name inside ~/Documents/memo.');
    let parent = root;
    for (const part of relative.split(path.sep).slice(0, -1)) {
        parent = path.join(parent, part);
        try { await fs.promises.mkdir(parent); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        const metadata = await fs.promises.lstat(parent);
        if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error('Memo path must not contain symlinks.');
    }
    await assertMemoRoot(rootPath, root);
    try {
        await fs.promises.writeFile(target, '', { flag: 'wx' });
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        await validateMemo(target, rootPath, root);
    }
    return validateMemo(target, rootPath, root);
}

function createMemoCommands(vscode, memoRootPath = path.join(os.homedir(), 'Documents', 'memo')) {
    let activePicker;
    let activePrompt;

    async function refreshPicker(state) {
        const query = state.picker.value;
        state.picker.items = (await memoItems(state.root, state.root)).sort((left, right) => left.description.localeCompare(right.description));
        state.picker.value = query;
    }

    function endPicker(state) {
        if (state.finished) return;
        state.finished = true;
        if (activePicker === state) activePicker = undefined;
        setContext(vscode, 'equanz.memoPicker', false);
        state.picker.dispose();
        state.resolve(state.selection);
    }

    function resumePicker(state) {
        if (activePicker !== state || state.finished) return;
        void refreshPicker(state).then(() => {
            setContext(vscode, 'equanz.memoPicker', true);
            state.picker.show();
        }).catch((error) => {
            vscode.window.showErrorMessage(`Could not refresh memos: ${error.message}`);
            endPicker(state);
        });
    }

    function isDirtyMemo(target) {
        return (vscode.workspace.textDocuments || []).some((document) =>
            document.isDirty && document.uri?.scheme === 'file' && path.resolve(document.uri.fsPath) === target
        );
    }

    async function finishDelete(state, prompt) {
        if (state.prompt !== prompt) return;
        state.prompt = undefined;
        activePrompt = undefined;
        setContext(vscode, 'equanz.memoDeleteConfirm', false);
        prompt.inputBox.dispose();
        if (prompt.confirmed) {
            try {
                const target = await validateMemo(prompt.target, memoRootPath, state.root);
                if (isDirtyMemo(target)) {
                    vscode.window.showInformationMessage('Save or discard the memo before moving it to Trash.');
                } else {
                    await vscode.workspace.fs.delete(vscode.Uri.file(target), { useTrash: true });
                }
            } catch (error) {
                vscode.window.showErrorMessage(`Could not move memo to Trash: ${error.message}`);
            }
        }
        resumePicker(state);
    }

    async function deleteMemo() {
        const state = activePicker;
        const selected = state?.picker.activeItems?.[0];
        if (!state || state.prompt || !selected?.path) return;
        try {
            const target = await validateMemo(selected.path, memoRootPath, state.root);
            if (isDirtyMemo(target)) {
                vscode.window.showInformationMessage('Save or discard the memo before moving it to Trash.');
                return;
            }
            const inputBox = vscode.window.createInputBox();
            const prompt = { inputBox, target, confirmed: false };
            state.prompt = prompt;
            activePrompt = prompt;
            setContext(vscode, 'equanz.memoPicker', false);
            setContext(vscode, 'equanz.memoDeleteConfirm', true);
            inputBox.title = 'Move Memo to Trash?';
            inputBox.prompt = `Move "${path.basename(target)}" to Trash? (y/n)`;
            inputBox.placeholder = 'y/n';
            inputBox.ignoreFocusOut = true;
            inputBox.onDidChangeValue((value) => {
                const answer = value.trim().toLowerCase();
                inputBox.validationMessage = answer && answer !== 'y' && answer !== 'n' ? 'Enter y or n.' : undefined;
            });
            inputBox.onDidAccept(() => {
                const answer = inputBox.value.trim().toLowerCase();
                if (answer === 'y') {
                    prompt.confirmed = true;
                    inputBox.hide();
                } else if (answer === 'n') {
                    inputBox.hide();
                } else {
                    inputBox.validationMessage = 'Enter y or n.';
                }
            });
            inputBox.onDidHide(() => { void finishDelete(state, prompt); });
            state.picker.hide();
            inputBox.show();
        } catch (error) {
            vscode.window.showInformationMessage(`Memo cannot be moved to Trash: ${error.message}`);
            await refreshPicker(state);
        }
    }

    async function openMemo() {
        if (activePicker) return;
        let root;
        try {
            await fs.promises.mkdir(memoRootPath, { recursive: true });
            const metadata = await fs.promises.lstat(memoRootPath);
            if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error('Memo root must be a directory.');
            root = await fs.promises.realpath(memoRootPath);
            const picker = vscode.window.createQuickPick();
            enableFuzzyMatching(picker);
            picker.title = 'Memo';
            picker.placeholder = 'Choose a memo or type a new name (C-j confirm, C-c C-k moves selection to Trash)';
            picker.items = (await memoItems(root, root)).sort((left, right) => left.description.localeCompare(right.description));
            const selected = await new Promise((resolve) => {
                const state = { picker, root, resolve, selection: undefined, prompt: undefined, finished: false };
                activePicker = state;
                picker.onDidAccept(() => {
                    const item = picker.activeItems?.[0];
                    state.selection = item?.path ? { path: item.path } : { value: picker.value };
                    picker.hide();
                });
                picker.onDidHide(() => {
                    if (!state.prompt) endPicker(state);
                });
                setContext(vscode, 'equanz.memoPicker', true);
                picker.show();
            });
            if (!selected) return;
            const target = selected.path ? selected.path : newMemoPath(selected.value, root);
            if (!target) throw new Error('Use a relative Markdown name inside ~/Documents/memo.');
            if (selected.path) await validateMemo(target, memoRootPath, root);
            else await createMemoFile(target, memoRootPath, root);
            await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(target), {
                viewColumn: vscode.ViewColumn.Active, preserveFocus: false, preview: false
            });
        } catch (error) {
            vscode.window.showErrorMessage(`Could not open memo: ${error.message}`);
        }
    }

    return {
        'equanz.memo.open': openMemo,
        'equanz.memo.delete': deleteMemo,
        'equanz.memo.confirmDelete': () => {
            if (!activePrompt) return;
            activePrompt.confirmed = true;
            activePrompt.inputBox.hide();
        },
        'equanz.memo.cancelDelete': () => activePrompt?.inputBox.hide()
    };
}

module.exports = { createMemoCommands, memoItems, newMemoPath, validateMemo };
