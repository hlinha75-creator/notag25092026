require('dotenv').config();
const { configurationProblems } = require('../src/config/validate');

const problems = configurationProblems(process.env);
if (problems.length) {
  console.error('Verifique as variáveis em .env.example e o runtime:');
  for (const problem of problems) console.error('- ' + problem);
  process.exitCode = 1;
} else {
  console.log('Configuração e runtime validados.');
}
