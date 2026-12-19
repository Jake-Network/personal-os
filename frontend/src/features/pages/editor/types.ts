/** A record a page mention can point at. Pages use table `pages`. */
export interface MentionTarget {
  table: string;
  id: number;
  label: string;
  icon?: string | null;
}

/** The caller-supplied hooks the editor's plugins read. They change between renders, so plugins read them late. */
export interface EditorCallbacks {
  uploadImage?: (file: File) => Promise<{ attachmentId: number }>;
  searchPages?: (query: string) => Promise<MentionTarget[]>;
  createSubpage?: () => Promise<MentionTarget>;
  onOpenMention?: (target: { table: string; id: number }) => void;
  mentionLabels?: Record<string, string>;
  mentionIcons?: Record<string, string | null | undefined>;
}

export const mentionKey = (table: string, id: number) => `${table}:${id}`;

/**
 * The one mutable object shared by the React component and the ProseMirror plugins. The component writes the latest
 * props into it after each render; plugins and node views read it when they act, so they never hold stale callbacks.
 */
export class EditorBridge {
  callbacks: EditorCallbacks = {};
  private linkOpener: (() => boolean) | null = null;
  private readonly mentionViews = new Set<() => void>();

  /** The formatting toolbar registers how to open its link box while it is mounted (Mod-K). */
  setLinkOpener(open: (() => boolean) | null) {
    this.linkOpener = open;
  }

  openLink(): boolean {
    return this.linkOpener?.() ?? false;
  }

  sync(callbacks: EditorCallbacks) {
    const relabel = callbacks.mentionLabels !== this.callbacks.mentionLabels || callbacks.mentionIcons !== this.callbacks.mentionIcons;
    this.callbacks = callbacks;
    if (relabel) this.mentionViews.forEach(refresh => refresh());
  }

  /** Registers a mention node view that redraws when the live titles change. Returns the unregister function. */
  watchMention(refresh: () => void) {
    this.mentionViews.add(refresh);
    return () => {
      this.mentionViews.delete(refresh);
    };
  }
}
