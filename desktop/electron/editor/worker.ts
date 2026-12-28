// Bundled separately from Electron. No access to webContents, user settings,
// providers or credentials. All path arguments are resolved in the bound root.
import { parentPort, workerData } from 'node:worker_threads';
import { assertProject } from '../../../src/core/projectIdentity.js';
import { ProjectFiles } from './projectFiles.js';
import { editorFailure } from './paths.js';
import type { IndexStart, IndexRequest, IndexReply } from './protocol.js';
import type { EditorResult } from '../../src/shared/editor.js';
const { root, key, mode, cache } = workerData as IndexStart;
assertProject(root, key);
const files = new ProjectFiles(root, mode, cache);
const jobs = new Map<number, AbortController>();
const send = (message: IndexReply) => parentPort!.postMessage(message);
parentPort!.on('message', async (request: IndexRequest) => {
  if (request.type === 'changed') {
    files.changed(request.path);
    return;
  }
  const { id } = request;
  if (request.type === 'cancel') {
    jobs.get(id)?.abort();
    return;
  }
  const job = new AbortController();
  jobs.set(id, job);
  const { command } = request;
  let result: EditorResult;
  try {
    assertProject(root, key);
    result =
      command.type === 'search'
        ? {
            ok: true,
            content: await files.search(
              command.query,
              job.signal,
              command.query.ticket && !command.source.candidate
                ? (progress) => {
                    if (!job.signal.aborted) send({ id, progress });
                  }
                : undefined,
            ),
          }
        : { ok: true, listing: await files.list(command.query, job.signal) };
    assertProject(root, key);
  } catch (error) {
    result = { ok: false, error: editorFailure(error) };
  } finally {
    jobs.delete(id);
  }
  if (!job.signal.aborted) send({ id, result, bytes: files.bytes });
});
parentPort!.on('close', () => files.dispose());
