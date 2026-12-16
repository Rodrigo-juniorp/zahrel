const { execSync } = require('child_process');
try {
  const result = execSync('cd C:\\Users\\rsant\\OneDrive\\Documentos\\Projeto Padrão\\ZAHREL && npx tsc --noEmit', { maxWait: 120000, shell: 'cmd.exe' });
  console.log('Success - no errors');
} catch (e) {
  console.log('Errors output:');
  const output = e.stdout?.toString() || e.stderr?.toString();
  // Print first 30 lines
  const lines = output.split('\n').slice(0, 30);
  lines.forEach(l => console.log(l));
}