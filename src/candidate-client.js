// Each client owns a selected result set. A new query supersedes all reads
// against the old one. Panning keeps at most one viewport in flight plus
// the latest request, so an old drag cannot fill the worker's message queue.
export function createCandidateClient() {
  let worker;
  let generation = 0;
  let nextId = 0;
  let drawing;
  let queued;
  let destroyed = false;
  const pending = new Map();

  function cancel(viewOnly = false) {
    for (const [id, task] of pending) {
      if (viewOnly && task.action !== 'viewport') continue;
      task.reject(new DOMException('候选查询已取消', 'AbortError'));
      pending.delete(id);
    }
    queued = undefined;
    if (!viewOnly) drawing = undefined;
  }

  function send(message) {
    try {
      worker.postMessage(message);
      if (message.action === 'viewport') drawing = message.id;
    } catch (error) {
      pending.get(message.id).reject(error);
      pending.delete(message.id);
    }
  }

  function receive({ data: { id, result, error } }) {
    if (id === drawing) {
      drawing = undefined;
      if (queued) {
        send(queued);
        queued = undefined;
      }
    }
    const task = pending.get(id);
    if (!task) return;
    pending.delete(id);
    if (error) task.reject(new Error(error));
    else task.resolve(result);
  }

  function failed(event) {
    if (event.currentTarget !== worker) return;
    worker.terminate();
    worker = undefined;
    for (const task of pending.values()) task.reject(new Error('候选机位计算中断，请重试'));
    pending.clear();
    drawing = queued = undefined;
  }

  function request(action, params) {
    return new Promise((resolve, reject) => {
      if (destroyed) throw new DOMException('候选查询已关闭', 'AbortError');
      if (!worker) {
        worker = new Worker(new URL('./candidate-worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = receive;
        worker.onerror = worker.onmessageerror = failed;
      }
      const id = ++nextId;
      pending.set(id, { action, resolve, reject });
      const message = { id, generation, action, params };
      if (action === 'viewport' && drawing) queued = message;
      else send(message);
    });
  }

  return {
    query(params) {
      cancel();
      generation++;
      return request('query', params);
    },
    viewport(params) {
      cancel(true);
      return request('viewport', params);
    },
    page(offset = 0, limit = 30) {
      return request('page', { offset, limit });
    },
    members(groups, offset = 0, limit = 30) {
      const refs = groups.map(({ groupRef }) => ({ groupRef }));
      return request('members', { groups: refs, offset, limit });
    },
    async destroy() {
      destroyed = true;
      cancel();
      worker?.terminate();
      worker = undefined;
    },
  };
}
