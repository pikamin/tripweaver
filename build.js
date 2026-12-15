const fs = require('fs');
let html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('styles.css', 'utf8');
const js = ['data.js', 'planner.js', 'chat.js', 'cloud.js', 'ai.js', 'app.js'].map(f => `/* ===== ${f} ===== */\n` + fs.readFileSync(f, 'utf8')).join('\n\n');

/* 容忍 style/script 标签上被编辑器注入的额外属性（data-page-node-id 等） */
html = html.replace(/<link[^>]*href="styles\.css"[^>]*>/i, () => '<style>\n' + css + '\n</style>');
const localTags = /<script[^>]*src="(?:data|planner|chat|cloud|ai|app)\.js"[^>]*><\/script>\s*/g;
html = html.replace(localTags, () => '');
html = html.replace(/<\/body>/i, () => '<script>\n' + js + '\n</script>\n</body>');

fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/行迹·AI旅行规划小助手.html', html, 'utf8');
console.log('built', (html.length / 1024).toFixed(0) + ' KB');
