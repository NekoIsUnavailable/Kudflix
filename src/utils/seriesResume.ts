import type { LocalFile } from '../components/NetflixUI';
import { isWatched } from './watched';
import { getWatchHistorySnapshot } from './watchHistory';

/** Seconds from the end at which an episode counts as finished (matches buildSession). */
const FINISHED_TAIL_SECONDS = 30;

function lastWatchedKey(profileId: string): string {
  return `netflix_lastwatched_${profileId}`;
}

function normPath(p: string): string {
  return p.replace(/\//g, '\\').toLowerCase();
}

/** path -> epoch ms of the last time playback progress was saved for it. */
export function loadLastWatched(profileId: string | null | undefined): Record<string, number> {
  if (!profileId) return {};
  try {
    const raw = localStorage.getItem(lastWatchedKey(profileId));
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function recordLastWatched(profileId: string, path: string, at = Date.now()): void {
  const map = loadLastWatched(profileId);
  map[path] = at;
  try {
    localStorage.setItem(lastWatchedKey(profileId), JSON.stringify(map));
  } catch {
    // storage full / unavailable: resume falls back to watch history
  }
}

/**
 * When each episode was last watched: the saved timestamps, plus watch-history
 * entries for anything watched before timestamps were recorded.
 */
function lastWatchedTimes(profileId: string, episodes: LocalFile[]): Map<string, number> {
  const wanted = new Set(episodes.map((ep) => normPath(ep.path)));
  const times = new Map<string, number>();
  const note = (path: string, at: number) => {
    const key = normPath(path);
    if (!wanted.has(key) || !Number.isFinite(at)) return;
    if (at > (times.get(key) ?? 0)) times.set(key, at);
  };
  for (const [path, at] of Object.entries(loadLastWatched(profileId))) note(path, at);
  for (const entry of getWatchHistorySnapshot(profileId)) note(entry.path, Date.parse(entry.watchedAt));
  return times;
}

function isFinished(ep: LocalFile, progresses: Record<string, number>, profileId: string): boolean {
  if (isWatched(ep, progresses, profileId)) return true;
  const pos = progresses[ep.path] ?? 0;
  return Boolean(ep.duration && pos > 0 && pos >= ep.duration - FINISHED_TAIL_SECONDS);
}

/**
 * Episode a series' Play button should start, like Netflix: the most recently
 * watched episode if it's unfinished (buildSession then resumes its position),
 * otherwise the episode after it. Null when nothing has been watched yet or the
 * last-watched episode was the final one, so callers start from the beginning.
 */
export function findSeriesResumeEpisode(
  folder: LocalFile,
  progresses: Record<string, number>,
  profileId: string | null | undefined,
): LocalFile | null {
  const episodes = folder.folderFiles ?? [];
  if (!profileId || episodes.length === 0) return null;

  const times = lastWatchedTimes(profileId, episodes);
  let lastIndex = -1;
  let lastAt = 0;
  episodes.forEach((ep, i) => {
    const at = times.get(normPath(ep.path)) ?? 0;
    if (at > lastAt) {
      lastAt = at;
      lastIndex = i;
    }
  });

  // No timestamps at all (older data): the furthest-along episode with progress.
  if (lastIndex < 0) {
    for (let i = episodes.length - 1; i >= 0; i--) {
      if ((progresses[episodes[i].path] ?? 0) > 5) {
        lastIndex = i;
        break;
      }
    }
  }
  if (lastIndex < 0) return null;

  const last = episodes[lastIndex];
  if (!isFinished(last, progresses, profileId)) return last;
  return episodes[lastIndex + 1] ?? null;
}
