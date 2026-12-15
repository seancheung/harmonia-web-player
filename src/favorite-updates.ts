import type { Track } from "./model";

type Favorite = Pick<Track, "favorite" | "favoritedAt">;

type Change = {
  confirmed: Favorite;
  value: Favorite;
  version: number;
  pending: number;
  tail: Promise<void>;
};

// Apply immediately, serialize per track, and roll back only the latest intent.
export class FavoriteUpdates {
  version = 0;
  private changes = new Map<string, Change>();
  constructor(
    private send: (id: string, favorite: boolean) => Promise<Favorite>,
    private apply: (
      id: string,
      favorite: boolean,
      favoritedAt?: number,
    ) => void,
  ) {}
  set(
    id: string,
    value: boolean,
    initial: boolean,
    initialAt?: number,
  ): Promise<void> {
    let change = this.changes.get(id);
    if (!change) {
      const previous = { favorite: initial, favoritedAt: initialAt };
      change = {
        confirmed: previous,
        value: previous,
        version: 0,
        pending: 0,
        tail: Promise.resolve(),
      };
      this.changes.set(id, change);
    }
    const current = change;
    const version = ++this.version;
    current.version = version;
    current.value = { favorite: value };
    current.pending++;
    this.apply(id, value);
    const request = current.tail.then(async () => {
      try {
        const result = await this.send(id, value);
        current.confirmed = result;
        if (current.version === version) {
          current.value = result;
          current.version = ++this.version;
          if (result.favorite !== value || result.favoritedAt !== undefined)
            this.apply(id, result.favorite, result.favoritedAt);
        }
      } catch (error) {
        if (current.version === version) {
          current.value = current.confirmed;
          current.version = ++this.version;
          this.apply(id, current.value.favorite, current.value.favoritedAt);
          throw error;
        }
      } finally {
        current.pending--;
      }
    });
    current.tail = request.catch(() => {});
    return request;
  }
  merge(tracks: Track[], since: number): Track[] {
    return tracks.map((track) => {
      const change = this.changes.get(track.id);
      if (!change) return track;
      if (change.pending > 0 || change.version > since) {
        const { favorite, favoritedAt } = change.value;
        return { ...track, favorite, favoritedAt };
      }
      const { favorite, favoritedAt } = track;
      change.confirmed = change.value = { favorite, favoritedAt };
      return track;
    });
  }
}
