const url = `http://127.0.0.1:${process.env.PORT || 3000}`;
const files = [
  'src/filters/FilterStackPanel.tsx',
  'src/editor/VideoEditor.tsx',
  'src/editor/Sidebar.tsx',
];

for (const f of files) {
  const res = await fetch(`${url}/${f}`);
  const text = await res.text();
  const hit =
    text.includes('onPreviewEffect') ||
    text.includes('catalogPreview') ||
    text.includes('previewFilterCssFull') ||
    text.includes('Podglad efektu');
  console.log(`${res.status === 200 && hit ? 'PASS' : 'FAIL'} ${f} -> ${res.status} (${text.length} B)`);
}
