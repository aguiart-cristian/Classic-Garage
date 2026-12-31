#!/usr/bin/env node
/**
 * Gera um hash scrypt seguro para APP_ACCESS_PASSWORD_HASH e um SESSION_SECRET aleatório
 * para configurar a autenticação de IA do Classic Garage na Vercel.
 *
 * Uso (interativo, sem expor a senha no histórico do shell):
 *   node scripts/hash-password.mjs
 */
import { randomBytes, scryptSync } from 'node:crypto';
import readline from 'node:readline';

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const SCRYPT_KEY_LENGTH = 64;

if (process.argv.length > 2) {
  console.error(
    'Erro de segurança: não informe a senha como argumento de linha de comando (isso fica salvo no histórico do terminal).',
  );
  console.error('Execute apenas: node scripts/hash-password.mjs');
  process.exit(1);
}

function readHiddenLine(promptText) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });

    const originalWrite = rl._writeToOutput;
    let muted = false;

    rl._writeToOutput = function writeHidden(str) {
      if (muted) {
        if (str.includes('\n') || str.includes('\r')) {
          process.stdout.write('\n');
        }
        return;
      }
      originalWrite.call(this, str);
    };

    if (process.stdin.isTTY) {
      process.stdout.write(promptText);
      muted = true;
    }

    rl.question(process.stdin.isTTY ? '' : promptText, (answer) => {
      muted = false;
      rl.close();
      resolve(answer);
    });

    rl.on('SIGINT', () => {
      muted = false;
      rl.close();
      reject(new Error('Operação cancelada.'));
    });
  });
}

async function main() {
  try {
    const password = await readHiddenLine(
      'Digite a senha de acesso à IA (mínimo 12 caracteres; recomendamos frase-senha longa ou 16+ caracteres): ',
    );
    if (!password || password.length < 12) {
      console.error(
        '\nA senha deve ter pelo menos 12 caracteres. Recomendamos usar uma frase-senha longa ou 16+ caracteres aleatórios.',
      );
      process.exit(1);
    }

    if (process.stdin.isTTY) {
      const confirmation = await readHiddenLine('Confirme a senha de acesso à IA: ');
      if (password !== confirmation) {
        console.error('\nAs senhas não coincidem. Nenhuma chave foi gerada.');
        process.exit(1);
      }
    }

    const salt = randomBytes(16);
    const derived = scryptSync(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_PARAMS);
    const passwordHash = `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`;
    const sessionSecret = randomBytes(32).toString('hex');

    console.log('\nCopie as variáveis abaixo para Environment Variables na Vercel (Production):\n');
    console.log(`APP_ACCESS_PASSWORD_HASH=${passwordHash}`);
    console.log(`SESSION_SECRET=${sessionSecret}`);
    console.log('\nNada foi gravado em disco. Não faça commit destes valores no repositório.');
  } catch (err) {
    console.error('\n' + (err instanceof Error ? err.message : 'Falha ao gerar o hash.'));
    process.exit(1);
  }
}

void main();
