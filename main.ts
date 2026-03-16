import {
  App,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  requestUrl,
} from "obsidian";

interface OMDbPosterSettings {
  apiKey: string;
  moviesFolder: string;
  updateExistingUrls: boolean;
  availableTags: string[];
}

const DEFAULT_SETTINGS: OMDbPosterSettings = {
  apiKey: "",
  moviesFolder: "Home/Media/Movies",
  updateExistingUrls: false,
  availableTags: ["#watch", "#anime", "#favorite-anime", "#watched", "#movie"],
};

const TAG_HOTKEYS = ["r", "s", "t", "e", "i", "o", "a", "w"];

interface OMDbResult {
  title: string;
  year: string;
  posterUrl: string | null;
  mediaType: "movie" | "series";
}

interface NoteMetadata {
  file: TFile;
  title: string;
  year: string | null;
  category: string | null;
  currentPoster: string | null;
  needsUpdate: boolean;
}

export default class OMDbPosterPlugin extends Plugin {
  settings: OMDbPosterSettings;

  async onload() {
    await this.loadSettings();

    this.addRibbonIcon("image", "Update OMDb Posters", () => {
      this.startPosterUpdate();
    });

    this.addCommand({
      id: "update-all-posters",
      name: "Scan and update all posters",
      callback: () => {
        this.startPosterUpdate();
      },
    });

    this.addCommand({
      id: "update-current-poster",
      name: "Update poster for current note",
      callback: () => {
        const activeFile = this.app.workspace.getActiveFile();
        if (activeFile) {
          this.updateSingleNote(activeFile);
        } else {
          new Notice("No active file");
        }
      },
    });

    this.addCommand({
      id: "tag-manager-all",
      name: "Tag Manager (All Notes in Folder)",
      callback: () => {
        this.startTagManager();
      },
    });

    this.addCommand({
      id: "tag-manager-current",
      name: "Tag Manager (Current Note)",
      callback: () => {
        const activeFile = this.app.workspace.getActiveFile();
        if (activeFile) {
          this.tagSingleNote(activeFile);
        } else {
          new Notice("No active file");
        }
      },
    });

    this.addSettingTab(new MediaManagerSettingTab(this.app, this));
  }

  async startTagManager() {
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((f) => f.path.startsWith(this.settings.moviesFolder));

    if (files.length === 0) {
      new Notice(`No notes found in "${this.settings.moviesFolder}"`);
      return;
    }

    new TagManagerModal(this.app, this, files).open();
  }

  async tagSingleNote(file: TFile) {
    new TagManagerModal(this.app, this, [file]).open();
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async startPosterUpdate() {
    if (!this.settings.apiKey) {
      new Notice("Please set your OMDb API key in settings");
      return;
    }

    const notes = await this.scanNotesForUpdate();
    if (notes.length === 0) {
      new Notice("No notes need poster updates");
      return;
    }

    new PosterUpdateModal(this.app, this, notes).open();
  }

  async updateSingleNote(file: TFile) {
    if (!this.settings.apiKey) {
      new Notice("Please set your OMDb API key in settings");
      return;
    }

    const metadata = await this.parseNoteMetadata(file);
    if (!metadata.needsUpdate) {
      new Notice("This note already has a valid poster URL");
      return;
    }

    new PosterUpdateModal(this.app, this, [metadata]).open();
  }

  async scanNotesForUpdate(): Promise<NoteMetadata[]> {
    const files = this.app.vault
      .getMarkdownFiles()
      .filter((f) => f.path.startsWith(this.settings.moviesFolder));

    const notesNeedingUpdate: NoteMetadata[] = [];

    for (const file of files) {
      const metadata = await this.parseNoteMetadata(file);
      if (metadata.needsUpdate) {
        notesNeedingUpdate.push(metadata);
      }
    }

    return notesNeedingUpdate;
  }

  async parseNoteMetadata(file: TFile): Promise<NoteMetadata> {
    const content = await this.app.vault.read(file);
    const inlineFields = this.parseInlineFields(content);
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;

    const title = file.basename;
    const year = this.extractStartYear(inlineFields.year || frontmatter?.year || "");
    const category = this.normalizeCategory(inlineFields.category || frontmatter?.category || "");
    const currentPoster = inlineFields.poster || frontmatter?.poster || null;

    const needsUpdate = this.checkNeedsUpdate(currentPoster);

    return {
      file,
      title,
      year,
      category,
      currentPoster,
      needsUpdate,
    };
  }

  parseInlineFields(content: string): Record<string, string> {
    const fields: Record<string, string> = {};
    const pattern = /^(\w+)::\s*(.+?)$/gm;
    let match;
    while ((match = pattern.exec(content)) !== null) {
      fields[match[1].toLowerCase()] = match[2].trim();
    }
    return fields;
  }

  normalizeCategory(category: string): string {
    return category.replace(/[\[\]]/g, "").trim().toLowerCase();
  }

  extractStartYear(yearStr: string): string | null {
    const match = /(\d{4})/.exec(yearStr);
    return match ? match[1] : null;
  }

  checkNeedsUpdate(poster: string | null): boolean {
    if (!poster) return true;
    if (!poster.startsWith("http://") && !poster.startsWith("https://")) return true;
    if (this.settings.updateExistingUrls) return true;
    return false;
  }

  getMediaTypeHint(category: string | null): "movie" | "series" | null {
    if (!category) return null;
    if (["series", "tv", "show", "anime"].includes(category)) return "series";
    if (["movie", "film"].includes(category)) return "movie";
    return null;
  }

  async searchOMDb(
    title: string,
    year: string | null,
    mediaTypeHint: "movie" | "series" | null
  ): Promise<OMDbResult | null> {
    const apiKey = this.settings.apiKey;

    try {
      // First try exact title match
      let url = `https://www.omdbapi.com/?apikey=${apiKey}&t=${encodeURIComponent(title)}`;
      if (year) url += `&y=${year}`;
      if (mediaTypeHint) url += `&type=${mediaTypeHint}`;

      let response = await requestUrl({ url });
      let data = response.json;

      // If exact match found
      if (data.Response === "True" && data.Poster && data.Poster !== "N/A") {
        return {
          title: data.Title,
          year: data.Year,
          posterUrl: data.Poster,
          mediaType: data.Type === "series" ? "series" : "movie",
        };
      }

      // If no exact match, try search
      let searchUrl = `https://www.omdbapi.com/?apikey=${apiKey}&s=${encodeURIComponent(title)}`;
      if (mediaTypeHint) searchUrl += `&type=${mediaTypeHint}`;

      response = await requestUrl({ url: searchUrl });
      data = response.json;

      if (data.Response === "True" && data.Search && data.Search.length > 0) {
        // Find best match (prefer year match)
        let bestMatch = data.Search[0];
        if (year) {
          const yearMatch = data.Search.find((r: any) => r.Year.startsWith(year));
          if (yearMatch) bestMatch = yearMatch;
        }

        // Get full details for the match
        const detailUrl = `https://www.omdbapi.com/?apikey=${apiKey}&i=${bestMatch.imdbID}`;
        const detailResponse = await requestUrl({ url: detailUrl });
        const detailData = detailResponse.json;

        if (detailData.Poster && detailData.Poster !== "N/A") {
          return {
            title: detailData.Title,
            year: detailData.Year,
            posterUrl: detailData.Poster,
            mediaType: detailData.Type === "series" ? "series" : "movie",
          };
        }
      }

      return null;
    } catch (error) {
      console.error("OMDb search error:", error);
      return null;
    }
  }

  async updateNotePoster(file: TFile, posterUrl: string): Promise<void> {
    const content = await this.app.vault.read(file);
    let newContent: string;

    const inlinePosterMatch = /^poster::\s*.+$/m.exec(content);
    if (inlinePosterMatch) {
      newContent = content.replace(
        /^poster::\s*.+$/m,
        `poster:: ${posterUrl}`
      );
    } else {
      // Check if there are other inline fields and add poster after them
      const lastInlineField = /^(\w+::.*?)$/gm;
      let lastMatch = null;
      let match;
      while ((match = lastInlineField.exec(content)) !== null) {
        lastMatch = match;
      }

      if (lastMatch) {
        const insertPos = lastMatch.index + lastMatch[0].length;
        newContent =
          content.slice(0, insertPos) +
          `\nposter:: ${posterUrl}` +
          content.slice(insertPos);
      } else {
        // Add at the end of frontmatter or start of file
        const frontmatterEnd = /^---\n[\s\S]*?\n---/.exec(content);
        if (frontmatterEnd) {
          const insertPos = frontmatterEnd.index + frontmatterEnd[0].length;
          newContent =
            content.slice(0, insertPos) +
            `\n\nposter:: ${posterUrl}` +
            content.slice(insertPos);
        } else {
          newContent = `poster:: ${posterUrl}\n\n` + content;
        }
      }
    }

    await this.app.vault.modify(file, newContent);
  }
}

class PosterUpdateModal extends Modal {
  plugin: OMDbPosterPlugin;
  notes: NoteMetadata[];
  currentIndex: number;
  currentResult: OMDbResult | null;
  cardEl: HTMLElement | null;
  isAnimating: boolean;
  boundKeyHandler: (e: KeyboardEvent) => void;

  constructor(app: App, plugin: OMDbPosterPlugin, notes: NoteMetadata[]) {
    super(app);
    this.plugin = plugin;
    this.notes = notes;
    this.currentIndex = 0;
    this.currentResult = null;
    this.cardEl = null;
    this.isAnimating = false;
    this.boundKeyHandler = this.handleKeyPress.bind(this);
  }

  async onOpen() {
    this.modalEl.addClass("omdb-poster-modal");
    document.addEventListener("keydown", this.boundKeyHandler);
    await this.showCurrentNote();
  }

  handleKeyPress(e: KeyboardEvent) {
    if (this.isAnimating) return;

    if (e.key === "y" || e.key === "Y") {
      e.preventDefault();
      this.approve();
    } else if (e.key === "n" || e.key === "N") {
      e.preventDefault();
      this.skip();
    } else if (e.key === "q" || e.key === "Q" || e.key === "Escape") {
      e.preventDefault();
      this.close();
    }
  }

  async showCurrentNote() {
    const { contentEl } = this;
    contentEl.empty();

    if (this.currentIndex >= this.notes.length) {
      this.showCompletionScreen();
      return;
    }

    const note = this.notes[this.currentIndex];
    const mediaTypeHint = this.plugin.getMediaTypeHint(note.category);

    // Progress indicator
    const progressEl = contentEl.createDiv({ cls: "omdb-progress" });
    progressEl.createSpan({ text: `${this.currentIndex + 1} / ${this.notes.length}` });

    // Card container (for animations)
    const cardWrapper = contentEl.createDiv({ cls: "omdb-card-wrapper" });
    this.cardEl = cardWrapper.createDiv({ cls: "omdb-card" });

    // Loading state
    const loadingEl = this.cardEl.createDiv({ cls: "omdb-loading" });
    loadingEl.createSpan({ text: "Searching..." });

    this.currentResult = await this.plugin.searchOMDb(
      note.title,
      note.year,
      mediaTypeHint
    );

    loadingEl.remove();

    if (!this.currentResult || !this.currentResult.posterUrl) {
      this.cardEl.createDiv({ cls: "omdb-no-result", text: "No poster found" });
      this.cardEl.createDiv({ cls: "omdb-card-title", text: note.title });
    } else {
      // Poster image
      const img = this.cardEl.createEl("img", {
        attr: { src: this.currentResult.posterUrl },
        cls: "omdb-poster-img",
      });

      // Title overlay
      const titleOverlay = this.cardEl.createDiv({ cls: "omdb-card-overlay" });
      titleOverlay.createDiv({ cls: "omdb-card-title", text: this.currentResult.title });
      titleOverlay.createDiv({
        cls: "omdb-card-year",
        text: `${this.currentResult.year} · ${this.currentResult.mediaType.toUpperCase()}`
      });

      // Year mismatch warning
      if (note.year && !this.currentResult.year.startsWith(note.year)) {
        titleOverlay.createDiv({
          cls: "omdb-card-warning",
          text: `Note says ${note.year}`
        });
      }
    }

    // Feedback area (for emoji)
    contentEl.createDiv({ cls: "omdb-feedback" });

    // Hint
    const hintEl = contentEl.createDiv({ cls: "omdb-hints" });
    hintEl.createSpan({ text: "[Y] Approve  ·  [N] Skip  ·  [Q] Quit" });
  }

  showCompletionScreen() {
    const { contentEl } = this;
    const doneEl = contentEl.createDiv({ cls: "omdb-done" });
    doneEl.createDiv({ cls: "omdb-done-emoji", text: "✨" });
    doneEl.createDiv({ cls: "omdb-done-text", text: "All done!" });

    const closeHint = contentEl.createDiv({ cls: "omdb-hints" });
    closeHint.createSpan({ text: "Press any key to close" });
  }

  async approve() {
    if (!this.currentResult?.posterUrl || !this.cardEl) {
      this.skip();
      return;
    }

    this.isAnimating = true;

    // Show feedback emoji
    const feedbackEl = this.contentEl.querySelector(".omdb-feedback");
    if (feedbackEl) {
      feedbackEl.empty();
      feedbackEl.createSpan({ cls: "omdb-emoji omdb-emoji-approve", text: "✓" });
    }

    // Animate card out to the right
    this.cardEl.addClass("omdb-slide-right");

    const note = this.notes[this.currentIndex];

    try {
      await this.plugin.updateNotePoster(note.file, this.currentResult.posterUrl);
    } catch (error) {
      new Notice(`Failed to update ${note.title}`);
      console.error(error);
    }

    // Wait for animation then show next
    setTimeout(() => {
      this.currentIndex++;
      this.isAnimating = false;
      this.showCurrentNote();
    }, 300);
  }

  skip() {
    if (!this.cardEl) {
      this.currentIndex++;
      this.showCurrentNote();
      return;
    }

    this.isAnimating = true;

    // Show feedback emoji
    const feedbackEl = this.contentEl.querySelector(".omdb-feedback");
    if (feedbackEl) {
      feedbackEl.empty();
      feedbackEl.createSpan({ cls: "omdb-emoji omdb-emoji-deny", text: "✗" });
    }

    // Animate card out to the left
    this.cardEl.addClass("omdb-slide-left");

    // Wait for animation then show next
    setTimeout(() => {
      this.currentIndex++;
      this.isAnimating = false;
      this.showCurrentNote();
    }, 300);
  }

  onClose() {
    document.removeEventListener("keydown", this.boundKeyHandler);
    const { contentEl } = this;
    contentEl.empty();
  }
}

interface TagHotkey {
  key: string;
  tag: string;
}

class TagManagerModal extends Modal {
  plugin: OMDbPosterPlugin;
  files: TFile[];
  currentIndex: number;
  cardEl: HTMLElement | null;
  isAnimating: boolean;
  boundKeyHandler: (e: KeyboardEvent) => void;
  tagHotkeys: TagHotkey[];
  deletedCount: number;
  taggedCount: number;

  constructor(app: App, plugin: OMDbPosterPlugin, files: TFile[]) {
    super(app);
    this.plugin = plugin;
    this.files = files;
    this.currentIndex = 0;
    this.cardEl = null;
    this.isAnimating = false;
    this.boundKeyHandler = this.handleKeyPress.bind(this);
    this.tagHotkeys = this.assignHotkeys();
    this.deletedCount = 0;
    this.taggedCount = 0;
  }

  assignHotkeys(): TagHotkey[] {
    const tags = this.plugin.settings.availableTags;
    const availableKeys = [...TAG_HOTKEYS];

    // Shuffle the keys array
    for (let i = availableKeys.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [availableKeys[i], availableKeys[j]] = [availableKeys[j], availableKeys[i]];
    }

    return tags.map((tag, index) => ({
      key: availableKeys[index % availableKeys.length],
      tag: tag,
    }));
  }

  async onOpen() {
    this.modalEl.addClass("tag-manager-modal");
    document.addEventListener("keydown", this.boundKeyHandler);
    await this.showCurrentNote();
  }

  handleKeyPress(e: KeyboardEvent) {
    if (this.isAnimating) return;

    const key = e.key.toLowerCase();

    // Check for tag hotkeys
    const tagMatch = this.tagHotkeys.find(th => th.key === key);
    if (tagMatch) {
      e.preventDefault();
      this.applyTag(tagMatch.tag);
      return;
    }

    // Delete with 'd'
    if (key === "d") {
      e.preventDefault();
      this.deleteFile();
      return;
    }

    // Skip with 'n'
    if (key === "n") {
      e.preventDefault();
      this.skip();
      return;
    }

    // Quit
    if (key === "q" || e.key === "Escape") {
      e.preventDefault();
      this.close();
    }
  }

  async showCurrentNote() {
    const { contentEl } = this;
    contentEl.empty();

    if (this.currentIndex >= this.files.length) {
      this.showCompletionScreen();
      return;
    }

    const file = this.files[this.currentIndex];
    const content = await this.app.vault.read(file);
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const currentTags = this.extractTags(content, frontmatter);
    const posterUrl = this.extractPoster(content, frontmatter);

    // Progress indicator
    const progressEl = contentEl.createDiv({ cls: "tag-progress" });
    progressEl.createSpan({ text: `${this.currentIndex + 1} / ${this.files.length}` });

    // Card container
    const cardWrapper = contentEl.createDiv({ cls: "tag-card-wrapper" });
    this.cardEl = cardWrapper.createDiv({ cls: "tag-card" });

    // Poster image
    if (posterUrl) {
      const imgContainer = this.cardEl.createDiv({ cls: "tag-poster-container" });
      imgContainer.createEl("img", {
        cls: "tag-poster-img",
        attr: { src: posterUrl },
      });
    }

    // Title overlay (on poster or standalone)
    const overlayEl = this.cardEl.createDiv({ cls: posterUrl ? "tag-card-overlay" : "tag-card-info" });

    // File title
    const titleEl = overlayEl.createDiv({ cls: "tag-card-title" });
    titleEl.createSpan({ text: file.basename });

    // Current tags display
    const currentTagsEl = overlayEl.createDiv({ cls: "tag-current-tags" });
    if (currentTags.length > 0) {
      currentTagsEl.createSpan({ text: "Current: " });
      currentTags.forEach(tag => {
        currentTagsEl.createSpan({ cls: "tag-pill", text: tag });
      });
    } else {
      currentTagsEl.createSpan({ cls: "tag-none", text: "No tags" });
    }

    // Tag options
    const optionsEl = contentEl.createDiv({ cls: "tag-options" });

    this.tagHotkeys.forEach(th => {
      const optionEl = optionsEl.createDiv({ cls: "tag-option" });
      optionEl.createSpan({ cls: "tag-option-key", text: `[${th.key.toUpperCase()}]` });
      optionEl.createSpan({ cls: "tag-option-label", text: th.tag });
    });

    // Delete and skip options
    const actionsEl = contentEl.createDiv({ cls: "tag-actions" });
    actionsEl.createDiv({ cls: "tag-action tag-action-delete" }).innerHTML =
      `<span class="tag-option-key">[D]</span> Delete`;
    actionsEl.createDiv({ cls: "tag-action tag-action-skip" }).innerHTML =
      `<span class="tag-option-key">[N]</span> Skip`;
    actionsEl.createDiv({ cls: "tag-action tag-action-quit" }).innerHTML =
      `<span class="tag-option-key">[Q]</span> Quit`;

    // Feedback area
    contentEl.createDiv({ cls: "tag-feedback" });
  }

  extractTags(content: string, frontmatter: any): string[] {
    const tags: string[] = [];

    // Check frontmatter tags
    if (frontmatter?.tags) {
      if (Array.isArray(frontmatter.tags)) {
        tags.push(...frontmatter.tags.map((t: string) => t.startsWith("#") ? t : `#${t}`));
      } else if (typeof frontmatter.tags === "string") {
        tags.push(frontmatter.tags.startsWith("#") ? frontmatter.tags : `#${frontmatter.tags}`);
      }
    }

    // Check inline tags
    const inlineTagPattern = /#[\w-]+/g;
    const bodyContent = content.replace(/^---[\s\S]*?---/, "");
    const inlineTags = bodyContent.match(inlineTagPattern) || [];
    inlineTags.forEach(tag => {
      if (!tags.includes(tag)) tags.push(tag);
    });

    return tags;
  }

  extractPoster(content: string, frontmatter: any): string | null {
    // Check frontmatter poster
    if (frontmatter?.poster) {
      const poster = frontmatter.poster;
      if (poster.startsWith("http://") || poster.startsWith("https://")) {
        return poster;
      }
    }

    // Check inline poster field
    const inlinePosterMatch = /^poster::\s*(.+)$/m.exec(content);
    if (inlinePosterMatch) {
      const poster = inlinePosterMatch[1].trim().replace(/^["']|["']$/g, "");
      if (poster.startsWith("http://") || poster.startsWith("https://")) {
        return poster;
      }
    }

    return null;
  }

  async applyTag(tag: string) {
    if (!this.cardEl) return;

    this.isAnimating = true;
    const file = this.files[this.currentIndex];

    // Show feedback
    const feedbackEl = this.contentEl.querySelector(".tag-feedback");
    if (feedbackEl) {
      feedbackEl.empty();
      const feedbackSpan = feedbackEl.createSpan({ cls: "tag-feedback-text tag-feedback-apply" });
      feedbackSpan.textContent = `Applied ${tag}`;
    }

    this.cardEl.addClass("tag-slide-right");

    try {
      await this.updateNoteTag(file, tag);
      this.taggedCount++;
    } catch (error) {
      new Notice(`Failed to update ${file.basename}`);
      console.error(error);
    }

    setTimeout(() => {
      this.currentIndex++;
      this.isAnimating = false;
      this.showCurrentNote();
    }, 300);
  }

  async updateNoteTag(file: TFile, tag: string): Promise<void> {
    let content = await this.app.vault.read(file);
    const tagWithoutHash = tag.startsWith("#") ? tag.slice(1) : tag;

    // Get all configured tags to remove from body
    const allTags = this.plugin.settings.availableTags;

    // Remove inline tags from body (outside frontmatter)
    const frontmatterMatch = /^---\n([\s\S]*?)\n---/.exec(content);
    if (frontmatterMatch) {
      const frontmatterEnd = frontmatterMatch[0].length;
      let body = content.slice(frontmatterEnd);

      // Remove each configured tag from the body
      for (const t of allTags) {
        const tagPattern = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "g");
        body = body.replace(tagPattern, "");
      }

      // Clean up extra whitespace left behind
      body = body.replace(/\n{3,}/g, "\n\n").replace(/^[ \t]+$/gm, "");

      content = content.slice(0, frontmatterEnd) + body;
    } else {
      // No frontmatter, remove inline tags from entire content
      for (const t of allTags) {
        const tagPattern = new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "g");
        content = content.replace(tagPattern, "");
      }
      content = content.replace(/\n{3,}/g, "\n\n").replace(/^[ \t]+$/gm, "");
    }

    let newContent: string;

    // Check if frontmatter exists
    const newFrontmatterMatch = /^---\n([\s\S]*?)\n---/.exec(content);

    if (newFrontmatterMatch) {
      const frontmatter = newFrontmatterMatch[1];

      // Remove any existing tags (handles both single line and array formats)
      let cleanedFrontmatter = frontmatter
        .replace(/^tags:.*$(\n  - .*$)*/m, "") // Remove array format
        .replace(/^tags:\s*\[.*\]$/m, "")      // Remove inline array format
        .replace(/^tags:\s*.*$/m, "")          // Remove single value format
        .replace(/\n{2,}/g, "\n")              // Clean up empty lines
        .trim();

      // Add the new tag
      cleanedFrontmatter = cleanedFrontmatter + `\ntags: ${tagWithoutHash}`;

      newContent = content.replace(newFrontmatterMatch[0], `---\n${cleanedFrontmatter}\n---`);
    } else {
      // Create frontmatter with tag
      newContent = `---\ntags: ${tagWithoutHash}\n---\n\n${content}`;
    }

    await this.app.vault.modify(file, newContent);
  }

  async deleteFile() {
    if (!this.cardEl) {
      new Notice("No card element found");
      return;
    }

    this.isAnimating = true;
    const file = this.files[this.currentIndex];

    if (!file) {
      new Notice("No file found at current index");
      this.isAnimating = false;
      return;
    }

    // Show feedback
    const feedbackEl = this.contentEl.querySelector(".tag-feedback") as HTMLElement | null;
    if (feedbackEl) {
      feedbackEl.innerHTML = "";
      const feedbackSpan = document.createElement("span");
      feedbackSpan.className = "tag-feedback-text tag-feedback-delete";
      feedbackSpan.textContent = "Deleted";
      feedbackEl.appendChild(feedbackSpan);
    }

    this.cardEl.addClass("tag-slide-down");

    try {
      await this.app.vault.trash(file, false);
      this.deletedCount++;
      new Notice(`Deleted: ${file.basename}`);
    } catch (error) {
      new Notice(`Failed to delete ${file.basename}: ${error}`);
      console.error("Delete error:", error);
    }

    setTimeout(() => {
      this.currentIndex++;
      this.isAnimating = false;
      this.showCurrentNote();
    }, 300);
  }

  skip() {
    if (!this.cardEl) {
      this.currentIndex++;
      this.showCurrentNote();
      return;
    }

    this.isAnimating = true;

    const feedbackEl = this.contentEl.querySelector(".tag-feedback");
    if (feedbackEl) {
      feedbackEl.empty();
      const feedbackSpan = feedbackEl.createSpan({ cls: "tag-feedback-text tag-feedback-skip" });
      feedbackSpan.textContent = "Skipped";
    }

    this.cardEl.addClass("tag-slide-left");

    setTimeout(() => {
      this.currentIndex++;
      this.isAnimating = false;
      this.showCurrentNote();
    }, 300);
  }

  showCompletionScreen() {
    const { contentEl } = this;
    const doneEl = contentEl.createDiv({ cls: "tag-done" });
    doneEl.createDiv({ cls: "tag-done-emoji", text: "✨" });
    doneEl.createDiv({ cls: "tag-done-text", text: "All done!" });

    const statsEl = contentEl.createDiv({ cls: "tag-stats" });
    statsEl.createDiv({ text: `Tagged: ${this.taggedCount}` });
    statsEl.createDiv({ text: `Deleted: ${this.deletedCount}` });

    const closeHint = contentEl.createDiv({ cls: "tag-hints" });
    closeHint.createSpan({ text: "Press any key to close" });
  }

  onClose() {
    document.removeEventListener("keydown", this.boundKeyHandler);
    const { contentEl } = this;
    contentEl.empty();
  }
}

class MediaManagerSettingTab extends PluginSettingTab {
  plugin: OMDbPosterPlugin;

  constructor(app: App, plugin: OMDbPosterPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Media Manager Settings" });

    containerEl.createEl("h3", { text: "General" });

    new Setting(containerEl)
      .setName("Media Folder")
      .setDesc("Path to your movies/media folder")
      .addText((text) =>
        text
          .setPlaceholder("Home/Media/Movies")
          .setValue(this.plugin.settings.moviesFolder)
          .onChange(async (value) => {
            this.plugin.settings.moviesFolder = value;
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl("h3", { text: "Poster Updater" });

    new Setting(containerEl)
      .setName("OMDb API Key")
      .setDesc("Your OMDb API key (get one at omdbapi.com)")
      .addText((text) =>
        text
          .setPlaceholder("Enter your API key")
          .setValue(this.plugin.settings.apiKey)
          .onChange(async (value) => {
            this.plugin.settings.apiKey = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Update Existing URLs")
      .setDesc("Also update notes that already have poster URLs")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.updateExistingUrls)
          .onChange(async (value) => {
            this.plugin.settings.updateExistingUrls = value;
            await this.plugin.saveSettings();
          })
      );

    containerEl.createEl("h3", { text: "Tag Manager" });

    containerEl.createEl("p", {
      text: "Configure the tags available in the Tag Manager. Hotkeys (r, s, t, e, i, o, a, w) are randomly assigned each time.",
      cls: "setting-item-description",
    });

    // Display current tags with remove buttons
    const tagsContainer = containerEl.createDiv({ cls: "tags-settings-container" });
    this.renderTagsList(tagsContainer);

    // Add new tag input
    new Setting(containerEl)
      .setName("Add Tag")
      .setDesc("Add a new tag to the list (include # prefix)")
      .addText((text) =>
        text
          .setPlaceholder("#newtag")
          .onChange(() => {})
      )
      .addButton((button) =>
        button
          .setButtonText("Add")
          .onClick(async () => {
            const input = containerEl.querySelector(
              '.setting-item:last-of-type input[type="text"]'
            ) as HTMLInputElement;
            if (input && input.value.trim()) {
              let tag = input.value.trim();
              if (!tag.startsWith("#")) tag = "#" + tag;
              if (!this.plugin.settings.availableTags.includes(tag)) {
                this.plugin.settings.availableTags.push(tag);
                await this.plugin.saveSettings();
                input.value = "";
                this.renderTagsList(tagsContainer);
              }
            }
          })
      );
  }

  renderTagsList(container: HTMLElement) {
    container.empty();

    this.plugin.settings.availableTags.forEach((tag, index) => {
      const tagEl = container.createDiv({ cls: "tag-setting-item" });

      tagEl.createSpan({ cls: "tag-setting-label", text: tag });

      const removeBtn = tagEl.createEl("button", {
        cls: "tag-setting-remove",
        text: "×",
      });

      removeBtn.addEventListener("click", async () => {
        this.plugin.settings.availableTags.splice(index, 1);
        await this.plugin.saveSettings();
        this.renderTagsList(container);
      });
    });
  }
}
