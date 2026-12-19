// Injected into the isolated profile by zotero-research.py. Do not ship.
function startup() {
  probe();
}

async function probe() {
  const dir = __WORK__;
  const result = { version: Zotero.version, ok: false, checks: [] };
  function check(value, label) {
    if (!value) throw new Error(label);
    result.checks.push(label);
  }
  try {
    await Zotero.uiReadyPromise;
    check(Zotero.Profile.dir === PathUtils.join(dir, "profile") &&
      Zotero.DataDirectory.dir === PathUtils.join(dir, "data"), "isolated profile and library");
    const parent = new Zotero.Item("report");
    parent.setField("title", "Local probe");
    await parent.saveTx();
    const pdf = await Zotero.Attachments.importFromFile({
      file: PathUtils.join(dir, "fixture.pdf"), parentItemID: parent.id
    });
    const hash = () => pdf.getFilePathAsync().then(p => IOUtils.computeHexDigest(p, "sha256"));
    const before = await hash();
    await Zotero.Fulltext.indexItems([pdf.id], { complete: true });
    const term = "freedesktop";
    check((await pdf.attachmentText).includes(term), "read body text");
    const search = new Zotero.Search();
    search.libraryID = parent.libraryID;
    search.addCondition("fulltextContent", "contains", term);
    check((await search.search()).includes(pdf.id), "native full text matched");
    const hits = await Scholar.runCatalog({ libraryID: parent.libraryID }, { kind: "search", value: term });
    check(!hits.results.some(item => item.key === parent.key), "0.4.2 metadata search missed body-only term");

    // Known geometry from the public fixture. This does not test automatic placement.
    function create(type, rect, comment, extra = {}) {
      return Zotero.Annotations.saveFromJSON(pdf, {
        key: Zotero.Utilities.generateObjectKey(), type, color: "#ffd400", comment,
        text: type === "highlight" ? "Shared MIME-info Database" : "",
        position: { pageIndex: 0, rects: [rect], ...extra },
        pageLabel: "1", sortIndex: "00000|000000|00070", tags: []
      });
    }
    const get = item => pdf.getAnnotations().find(a => a.id === item.id);
    const mark = get(await create("highlight", [165, 694, 492, 719], "Original"));
    check(mark.annotationText === "Shared MIME-info Database" && mark.annotationPageLabel === "1",
      "read highlight and page");
    mark.annotationComment = "Updated";
    await mark.saveTx();
    check(get(mark).annotationComment === "Updated", "update comment");
    const box = get(await create("text", [36, 560, 136, 595], "Margin", { rotation: 0, fontSize: 12 }));
    check(box.annotationType === "text" && box.annotationComment === "Margin", "write and read text box");
    const note = get(await create("note", [138, 510, 160, 532], "Sticky"));
    check(note.annotationType === "note" && note.annotationComment === "Sticky", "write and read note");
    check(before === await hash(), "unchanged PDF bytes");
    result.ok = true;
  } catch (e) {
    result.error = String(e) + "\n" + e.stack;
  }
  await IOUtils.writeJSON(PathUtils.join(dir, "result.json"), result, { tmpPath: PathUtils.join(dir, "result.tmp") });
}
