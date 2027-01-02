/**
 * One read at a time for everyone who asks. Who asks while a read is under way shares
 * the one after it, so no answer comes from a read that began before its question.
 * Nothing is kept: this is not a cache.
 *
 * `failed` marks an answer that says the read didn't work. Those who waited get it at
 * once instead of a second wait for the same broken service.
 *
 * For a Node server only: a Worker may not hand one request's promise to another.
 */
export function nextRead<T>(
  read: () => Promise<T>,
  failed: (answer: T) => boolean
): () => Promise<T> {
  let running: Promise<T> | undefined;
  let waiting: Promise<T> | undefined;

  const start = () => {
    const answer = read().finally(() => {
      if (running === answer) {
        running = undefined;
      }
    });
    running = answer;
    return answer;
  };
  const afterRunning = async (before: Promise<T>) => {
    try {
      const answer = await before;
      if (failed(answer)) {
        return answer;
      }
    } catch {
      // The read under way was not ours to report: read again.
    } finally {
      waiting = undefined;
    }
    return start();
  };

  return () => {
    if (waiting) {
      return waiting;
    }
    if (!running) {
      return start();
    }
    waiting = afterRunning(running);
    return waiting;
  };
}
