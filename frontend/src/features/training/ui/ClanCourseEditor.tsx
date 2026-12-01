"use client";

import * as React from "react";
import { Button, Field, Modal, Segmented, errorText, useNotify, useT } from "@/shared";
import { ApiError } from "@/shared/api/client";
import { parseMarkup, trainingApi, type ClanCourse } from "@/features/training/model/course";
import { Blocks } from "@/features/training/ui/CourseReader";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Создание и правка курса клана: название, описание и текст в простой разметке с предпросмотром. */
export const ClanCourseEditor: React.FC<{ open: boolean; course: ClanCourse | null; onClose: () => void; onSaved: (c: ClanCourse) => void }> = ({ open, course, onClose, onSaved }) => {
  const t = useT();
  const notify = useNotify();
  const [title, setTitle] = React.useState("");
  const [summary, setSummary] = React.useState("");
  const [body, setBody] = React.useState("");
  const [mode, setMode] = React.useState<"edit" | "preview">("edit");
  const [busy, setBusy] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [showImageUrl, setShowImageUrl] = React.useState(false);
  const [imageUrl, setImageUrl] = React.useState("");
  const [imageAlt, setImageAlt] = React.useState("");
  const bodyRef = React.useRef<HTMLTextAreaElement>(null);
  const imageInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (!open) return;
    setTitle(course?.title ?? "");
    setSummary(course?.summary ?? "");
    setBody(course?.body ?? "");
    setMode("edit");
    setUploading(false);
    setShowImageUrl(false);
    setImageUrl("");
    setImageAlt("");
  }, [open, course]);

  const preview = React.useMemo(() => (mode === "preview" ? parseMarkup(title, summary, body, "preview") : null), [mode, title, summary, body]);

  const save = async () => {
    if (!title.trim() || uploading) return;
    setBusy(true);
    try {
      const input = { title: title.trim(), summary: summary.trim(), body };
      const saved = course ? await trainingApi.update(course.id, input) : await trainingApi.create(input);
      notify({ title: t("training.saved"), message: saved.title, tone: "success" });
      onSaved(saved);
    } catch (err) {
      notify({ title: t("training.saveFailed"), message: errorText(err, t("training.saveFailed")), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const updateBody = (next: string, selectionStart: number, selectionEnd = selectionStart) => {
    if (next.length > 60_000) {
      notify({ title: t("training.saveFailed"), message: t("training.form.bodyTooLong"), tone: "warning" });
      return;
    }
    setBody(next);
    requestAnimationFrame(() => {
      const textarea = bodyRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(selectionStart, selectionEnd);
    });
  };

  const insertAtSelection = (text: string) => {
    const textarea = bodyRef.current;
    const start = textarea?.selectionStart ?? body.length;
    const end = textarea?.selectionEnd ?? start;
    updateBody(`${body.slice(0, start)}${text}${body.slice(end)}`, start + text.length);
  };

  const wrapSelection = (before: string, after: string, placeholder: string) => {
    const textarea = bodyRef.current;
    const start = textarea?.selectionStart ?? body.length;
    const end = textarea?.selectionEnd ?? start;
    const selected = body.slice(start, end) || placeholder;
    updateBody(
      `${body.slice(0, start)}${before}${selected}${after}${body.slice(end)}`,
      start + before.length,
      start + before.length + selected.length,
    );
  };

  const prefixCurrentLine = (prefix: string) => {
    const textarea = bodyRef.current;
    const cursor = textarea?.selectionStart ?? body.length;
    const previousLineBreak = cursor === 0 ? -1 : body.lastIndexOf("\n", cursor - 1);
    const start = previousLineBreak + 1;
    const endAt = body.indexOf("\n", cursor);
    const end = endAt < 0 ? body.length : endAt;
    const line = body.slice(start, end);
    updateBody(`${body.slice(0, start)}${prefix}${line}${body.slice(end)}`, start + prefix.length, start + prefix.length + line.length);
  };

  const insertLink = () => {
    const textarea = bodyRef.current;
    const start = textarea?.selectionStart ?? body.length;
    const end = textarea?.selectionEnd ?? start;
    const label = body.slice(start, end) || t("training.form.linkText");
    const markdown = `[${label}](https://)`;
    const urlStart = start + label.length + 3;
    updateBody(`${body.slice(0, start)}${markdown}${body.slice(end)}`, urlStart, urlStart + "https://".length);
  };

  const insertImageByUrl = () => {
    let parsed: URL;
    try {
      parsed = new URL(imageUrl.trim());
    } catch {
      parsed = new URL("about:blank");
    }
    if (parsed.protocol !== "https:") {
      notify({ title: t("training.form.imageLink"), message: t("training.form.invalidImageLink"), tone: "warning" });
      return;
    }
    const alt = imageAlt.replace(/[\[\]\r\n]/g, " ").trim() || t("training.form.imageAltFallback");
    const src = parsed.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
    insertAtSelection(`![${alt}](${src})\n\n`);
    setImageUrl("");
    setImageAlt("");
    setShowImageUrl(false);
  };

  const uploadImage = async (file: File) => {
    if (!IMAGE_MIME_TYPES.has(file.type)) {
      notify({ title: t("training.form.uploadImage"), message: t("training.form.invalidImage"), tone: "warning" });
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      notify({ title: t("training.form.uploadImage"), message: t("training.form.imageTooLarge"), tone: "warning" });
      return;
    }

    setUploading(true);
    try {
      const media = await trainingApi.uploadImage(file);
      insertAtSelection(`![${media.alt}](${media.url})\n\n`);
      notify({ title: t("training.form.imageUploaded"), message: media.alt, tone: "success" });
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      const message = code === "course_media_invalid"
        ? t("training.form.invalidImage")
        : code === "course_media_too_large"
          ? t("training.form.imageTooLarge")
          : code === "course_media_storage"
            ? t("training.form.imageStorageUnavailable")
            : errorText(err, t("training.form.uploadFailed"));
      notify({ title: t("training.form.uploadFailed"), message, tone: "danger" });
    } finally {
      setUploading(false);
    }
  };

  const onImageFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) void uploadImage(file);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={course ? t("training.editCourse") : t("training.newCourse")}
      icon="training"
      widthClass="max-w-4xl"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button onClick={onClose} disabled={uploading}>{t("common.cancel")}</Button>
          <Button variant="primary" onClick={() => void save()} isLoading={busy} disabled={!title.trim() || uploading}>{t("common.save")}</Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 p-5">
        <Field label={t("training.form.title")} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder={t("training.form.titlePlaceholder")} />
        <Field label={t("training.form.summary")} value={summary} maxLength={300} onChange={(e) => setSummary(e.target.value)} placeholder={t("training.form.summaryPlaceholder")} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="field-label">{t("training.form.body")}</span>
          <Segmented
            size="sm"
            label={t("training.form.body")}
            value={mode}
            onChange={setMode}
            options={[{ value: "edit", label: t("training.form.write") }, { value: "preview", label: t("training.form.preview") }]}
          />
        </div>
        {mode === "edit" ? (
          <>
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-2" role="toolbar" aria-label={t("training.form.formatting")}>
              <Button className="h-8 min-h-0 px-2.5 text-sm font-bold" aria-label={t("training.form.bold")} title={t("training.form.bold")} disabled={uploading} onClick={() => wrapSelection("**", "**", t("training.form.selectedText"))}>B</Button>
              <Button className="h-8 min-h-0 px-2.5 text-sm italic" aria-label={t("training.form.italic")} title={t("training.form.italic")} disabled={uploading} onClick={() => wrapSelection("*", "*", t("training.form.selectedText"))}>I</Button>
              <Button className="h-8 min-h-0 px-2.5 text-sm underline underline-offset-2" aria-label={t("training.form.underline")} title={t("training.form.underline")} disabled={uploading} onClick={() => wrapSelection("__", "__", t("training.form.selectedText"))}>U</Button>
              <Button className="h-8 min-h-0 px-2 text-xs font-semibold" aria-label={t("training.form.heading")} title={t("training.form.heading")} disabled={uploading} onClick={() => prefixCurrentLine("### ")}>H3</Button>
              <Button className="h-8 min-h-0 px-2 text-xs" aria-label={t("training.form.bulletedList")} title={t("training.form.bulletedList")} disabled={uploading} onClick={() => prefixCurrentLine("- ")}>{t("training.form.bulletedList")}</Button>
              <Button className="h-8 min-h-0 px-2 text-xs" aria-label={t("training.form.numberedList")} title={t("training.form.numberedList")} disabled={uploading} onClick={() => prefixCurrentLine("1. ")}>1. {t("training.form.numberedList")}</Button>
              <Button className="h-8 min-h-0 px-2 text-xs" aria-label={t("training.form.insertLink")} title={t("training.form.insertLink")} disabled={uploading} onClick={insertLink}>{t("training.form.insertLink")}</Button>
              <span aria-hidden className="mx-1 h-5 w-px bg-[var(--border)]" />
              <Button className="h-8 min-h-0 px-2 text-xs" aria-label={t("training.form.uploadImage")} title={t("training.form.uploadImage")} disabled={uploading} onClick={() => imageInputRef.current?.click()}>
                {uploading ? t("training.form.uploadingImage") : t("training.form.uploadImage")}
              </Button>
              <Button className="h-8 min-h-0 px-2 text-xs" aria-label={t("training.form.imageLink")} title={t("training.form.imageLink")} disabled={uploading} active={showImageUrl} onClick={() => setShowImageUrl((value) => !value)}>
                {t("training.form.imageLink")}
              </Button>
              <input ref={imageInputRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="sr-only" onChange={onImageFileChange} />
            </div>
            {showImageUrl ? (
              <div className="grid gap-2 rounded-xl border border-[var(--border)] p-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(10rem,1fr)_auto] sm:items-end">
                <Field label={t("training.form.imageUrl")} type="url" value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} placeholder="https://…" />
                <Field label={t("training.form.imageAlt")} value={imageAlt} maxLength={100} onChange={(event) => setImageAlt(event.target.value)} placeholder={t("training.form.imageAltFallback")} />
                <Button variant="primary" disabled={!imageUrl.trim()} onClick={insertImageByUrl}>{t("training.form.insertImage")}</Button>
              </div>
            ) : null}
            <textarea ref={bodyRef} className="field field-mono min-h-[22rem] resize-y" value={body} maxLength={60000} onChange={(e) => setBody(e.target.value)} placeholder={t("training.form.example")} aria-label={t("training.form.body")} spellCheck disabled={uploading} />
            <p className="text-xs leading-relaxed text-fg-3">{t("training.form.help")}</p>
          </>
        ) : (
          <div className="course-preview">
            {preview && preview.sections.some((s) => s.title || s.topics.some((tp) => tp.title || tp.blocks.length)) ? (
              preview.sections.map((s, si) => (
                <div key={si}>
                  {s.title ? <div className="page-eyebrow mt-4">{s.title}</div> : null}
                  {s.topics.map((tp, ti) => (
                    <div key={ti} className="mt-2">
                      {tp.title ? <h3 className="course-page-title text-lg">{tp.title}</h3> : null}
                      <div className="course-body"><Blocks blocks={tp.blocks} onZoom={() => {}} /></div>
                    </div>
                  ))}
                </div>
              ))
            ) : (
              <p className="py-8 text-center text-sm text-fg-3">{t("training.form.previewEmpty")}</p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
