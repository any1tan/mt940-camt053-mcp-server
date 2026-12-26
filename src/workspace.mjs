import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export class UserInputError extends Error {
  constructor(message, code = 'invalid_input') {
    super(message);
    this.name = 'UserInputError';
    this.code = code;
  }
}

function pathParts(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    throw new UserInputError('Path must be a non-empty relative path.', 'invalid_path');
  }
  if (relativePath.includes('\0') || path.isAbsolute(relativePath)) {
    throw new UserInputError('Absolute paths and null bytes are not allowed.', 'invalid_path');
  }
  const parts = relativePath.split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some(part => part === '.' || part === '..')) {
    throw new UserInputError('Path traversal or dot segments are not allowed.', 'invalid_path');
  }
  return parts;
}

export async function resolveWorkspaceRoot({ root, cliMode = false } = {}) {
  const configured = root || process.env.MCP_WORKSPACE_ROOT || (cliMode ? process.cwd() : '');
  if (!configured || !path.isAbsolute(configured)) {
    throw new UserInputError('Set MCP_WORKSPACE_ROOT to an absolute directory.', 'workspace_not_configured');
  }
  let resolved;
  try {
    resolved = await realpath(configured);
  } catch {
    throw new UserInputError('Workspace root does not exist or is unreadable.', 'workspace_invalid');
  }
  if (resolved === path.parse(resolved).root) {
    throw new UserInputError('Refusing to use a filesystem root as the workspace.', 'workspace_too_broad');
  }
  if (!(await stat(resolved)).isDirectory()) {
    throw new UserInputError('Workspace root must be a directory.', 'workspace_invalid');
  }
  return resolved;
}

async function checkComponents(root, parts, allowMissingTail = false) {
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    current = path.join(current, parts[i]);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new UserInputError('Symlinks are not allowed in workspace paths.', 'symlink_blocked');
      if (i < parts.length - 1 && !info.isDirectory()) {
        throw new UserInputError('A parent path component is not a directory.', 'invalid_path');
      }
    } catch (error) {
      if (error instanceof UserInputError) throw error;
      if (error?.code === 'ENOENT' && allowMissingTail) return;
      if (error?.code === 'ENOENT') throw new UserInputError('Input file was not found in the workspace.', 'file_not_found');
      throw error;
    }
  }
}

function targetPath(root, parts) {
  const target = path.resolve(root, ...parts);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new UserInputError('Resolved path escapes the workspace root.', 'invalid_path');
  }
  return target;
}

export async function readWorkspaceText(relativePath, options = {}) {
  const parts = pathParts(relativePath);
  const root = await resolveWorkspaceRoot(options);
  const target = targetPath(root, parts);
  await checkComponents(root, parts);
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    const resolved = await realpath(target);
    const latest = await stat(resolved);
    if (!opened.isFile() || resolved !== target || opened.dev !== latest.dev || opened.ino !== latest.ino) {
      throw new UserInputError('Input must be a regular non-symlink file inside the workspace.', 'invalid_path');
    }
    const maxBytes = options.maxBytes || 8 * 1024 * 1024;
    if (opened.size > maxBytes) throw new UserInputError('Input file exceeds the size limit.', 'file_too_large');
    const buffer = Buffer.allocUnsafe(opened.size);
    let offset = 0;
    while (offset < opened.size) {
      const result = await handle.read(buffer, offset, opened.size - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset));
    } catch {
      throw new UserInputError('Input file must be UTF-8 text.', 'invalid_encoding');
    }
    return { relativePath: parts.join('/'), size: offset, text };
  } finally {
    await handle.close();
  }
}

export async function writeWorkspaceText(relativePath, text, options = {}) {
  if (typeof text !== 'string') throw new UserInputError('Output content must be text.', 'invalid_output');
  const bytes = Buffer.from(text, 'utf8');
  const maxBytes = options.maxBytes || 64 * 1024 * 1024;
  if (bytes.length > maxBytes) throw new UserInputError('Output exceeds the size limit.', 'file_too_large');
  const parts = pathParts(relativePath);
  const root = await resolveWorkspaceRoot(options);
  const target = targetPath(root, parts);
  let current = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    current = path.join(current, parts[i]);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new UserInputError('Refusing to write through a symlink directory.', 'symlink_blocked');
      if (!info.isDirectory()) throw new UserInputError('A parent path component is not a directory.', 'invalid_path');
    } catch (error) {
      if (error instanceof UserInputError) throw error;
      if (error?.code !== 'ENOENT') throw error;
      await mkdir(current, { mode: 0o755 });
    }
  }
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink()) throw new UserInputError('Refusing to write to a symlink.', 'symlink_blocked');
    if (!info.isFile()) throw new UserInputError('Output path exists and is not a regular file.', 'invalid_path');
    if (!options.overwrite) throw new UserInputError('Output already exists; pass overwrite: true to replace it.', 'file_exists');
  } catch (error) {
    if (error instanceof UserInputError) throw error;
    if (error?.code !== 'ENOENT') throw error;
  }
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW |
    (options.overwrite ? constants.O_TRUNC : constants.O_EXCL);
  let handle;
  try {
    handle = await open(target, flags, 0o644);
  } catch (error) {
    if (error?.code === 'EEXIST') throw new UserInputError('Output already exists; pass overwrite: true to replace it.', 'file_exists');
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new UserInputError('Output target is not a regular file.', 'invalid_path');
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.write(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesWritten) throw new UserInputError('Could not complete output write.', 'write_failed');
      offset += result.bytesWritten;
    }
  } finally {
    await handle.close();
  }
  return { relativePath: parts.join('/'), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}
