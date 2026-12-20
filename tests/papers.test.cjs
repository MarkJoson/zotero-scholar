const test = require('node:test');
const assert = require('node:assert/strict');
const S={};
new Function("Scholar",require("fs").readFileSync("plugin/src/papers.js","utf8"))(S);
const papers=S.papers;

function setup(items, attachments = {}) {
  global.Zotero = {
    Items: {
      getByLibraryAndKey(libraryID, key) {
        const item = items[key];
        return item && item.libraryID === libraryID ? item : null;
      },
      get(ids) { return ids.map(id => attachments[id]).filter(Boolean); }
    }
  };
}

function makeItem(key, options = {}) {
  return {
    libraryID: options.libraryID ?? 1,
    itemType: options.itemType ?? 'journalArticle',
    title: options.title ?? `Fresh ${key}`,
    deleted: options.deleted ?? false,
    getAttachments() { return options.attachments ?? []; },
    getField() { return this.title; },
    isRegularItem() { return this.itemType!=='attachment'; }
  };
}

const attachment = (pdf = true, deleted = false) => ({ deleted, isPDFAttachment: () => pdf });

test('normalize sanitizes entries', () => {
  assert.deepEqual(papers.normalize(), []);
  assert.deepEqual(papers.normalize('bad'), []);
  assert.deepEqual(papers.normalize([
    { key: 'ABCDEFGH', title: 'One', noPDF: true, extra: 1 },
    { key: 'ABCDEFGH', title: 'Duplicate' },
    { key: 'abcdefgh', title: 'Lowercase' },
    { key: 'ABCDEFG!', title: 'Symbol' },
    { key: 'ABCDEFG1', noPDF: false }
  ]), [
    { key: 'ABCDEFGH', title: 'One', noPDF: true },
    { key: 'ABCDEFG1', title: '', noPDF: false }
  ]);
});

test('update refreshes titles and PDF flags', () => {
  setup({
    AAAAAAAA: makeItem('AAAAAAAA', { title: 'Fresh A', attachments: [1] }),
    BBBBBBBB: makeItem('BBBBBBBB', { title: 'Fresh B', attachments: [2, 3] })
  }, { 1: attachment(true), 2: attachment(false), 3: attachment(true, true) });
  const session = { status: 'idle', papers: [] };
  const out = papers.update({ libraryID: 1 }, session, [
    { key: 'AAAAAAAA', title: 'Old A', noPDF: true, extra: 1 },
    { key: 'BBBBBBBB', title: 'Old B' }
  ]);
  assert.deepEqual(out, [
    { key: 'AAAAAAAA', title: 'Fresh A', noPDF: false },
    { key: 'BBBBBBBB', title: 'Fresh B', noPDF: true }
  ]);
  assert.equal(session.papers, out);
});

test('update enforces library, session state, max size, and valid papers', () => {
  setup({
    AAAAAAAA: makeItem('AAAAAAAA'),
    CCCCCCCC: makeItem('CCCCCCCC', { itemType: 'attachment' })
  });
  assert.throws(() => papers.update({}, {}, []), /有效文库/);
  assert.throws(() => papers.update({ libraryID: 1 }, { archived: true }, []), /空闲会话/);
  assert.throws(() => papers.update({ libraryID: 1 }, { status: 'running' }, []), /空闲会话/);
  const many = Array.from({ length: 51 }, (_, i) => ({ key: `P${String(i).padStart(7, '0')}` }));
  assert.throws(() => papers.update({ libraryID: 1 }, {}, many), /最多固定 50/);
  assert.throws(() => papers.update({ libraryID: 1 }, {}, [{ key: 'BBBBBBBB' }]), /已移除/);
  assert.throws(() => papers.update({ libraryID: 1 }, {}, [{ key: 'CCCCCCCC' }]), /文献父条目/);
});

test('resolve returns refreshed copy without mutating session', () => {
  setup({ AAAAAAAA: makeItem('AAAAAAAA', { title: 'Fresh A', attachments: [1] }) }, { 1: attachment(true) });
  const session = { papers: [{ key: 'AAAAAAAA', title: 'Old A', noPDF: true }] };
  const out = papers.resolve({ libraryID: 1 }, session);
  assert.deepEqual(out, [{ key: 'AAAAAAAA', title: 'Fresh A', noPDF: false }]);
  assert.notEqual(out, session.papers);
  assert.equal(session.papers[0].title, 'Old A');
});

test('resolve rejects removed, cross-library, and wrong-type papers', () => {
  const session = { papers: [{ key: 'AAAAAAAA', title: '', noPDF: false }] };
  setup({});
  assert.throws(() => papers.resolve({ libraryID: 1 }, session), /已移除/);
  global.Zotero.Items.getByLibraryAndKey = () => makeItem('AAAAAAAA', { libraryID: 2 });
  assert.throws(() => papers.resolve({ libraryID: 1 }, session), /其他文库/);
  setup({ AAAAAAAA: makeItem('AAAAAAAA', { itemType: 'attachment' }) });
  assert.throws(() => papers.resolve({ libraryID: 1 }, session), /文献父条目/);
});
