# Configuração de IA Centralizada e Autenticação — Classic Garage

Este guia explica como configurar a chave única do Google Gemini no servidor da Vercel e proteger todos os recursos de inteligência artificial com senha, sem precisar cadastrar chave pessoal em nenhum navegador ou celular.

---

## 1. Como funciona

- Todas as **5 rotas de IA** (`/api/ai-assistant`, `/api/analyze-vehicle`, `/api/generate-action-plan`, `/api/car-lookup` e `/api/extract-document`) rodam exclusivamente no servidor e usam a variável `GEMINI_API_KEY` configurada na Vercel.
- O navegador **nunca** recebe nem armazena a chave do Gemini.
- O acesso aos recursos de IA é protegido por uma **senha única do proprietário**, validada via `scrypt` (`timingSafeEqual`).
- Após o login, o servidor emite um cookie assinado com `HMAC-SHA256`:
  - Nome: `cg_session`
  - Atributos: `HttpOnly`, `SameSite=Strict`, `Path=/api`, `Secure` (em HTTPS/produção)
  - Validade: **30 dias por navegador/dispositivo**
- Todo o restante do Classic Garage (veículos, inspeções, manutenções, financeiro, galeria, relatórios e backups) continua funcionando **localmente, sem login e mesmo sem internet**.

---

## 2. Gerar o hash da senha e o `SESSION_SECRET`

No terminal, dentro da pasta do projeto (`D:\Classic-Garage-repo`), execute:

```bash
node scripts/hash-password.mjs
```

1. Digite a senha desejada (**mínimo de 12 caracteres**; recomendamos uma frase-senha longa ou pelo menos 16 caracteres aleatórios — ela não aparece na tela).
2. Confirme a senha.
3. O script exibirá na tela dois valores prontos para copiar:
   - `APP_ACCESS_PASSWORD_HASH=scrypt:...` (salt com 32 caracteres hexadecimais e hash com 128 caracteres hexadecimais)
   - `SESSION_SECRET=...`

> **Segurança:** o script recusa receber a senha como argumento de linha de comando para evitar que ela fique salva no histórico do terminal, não remove espaços nas extremidades e não grava nenhum arquivo no disco. Nunca faça commit desses valores.
>
> **Atenção sobre senhas antigas:** elevar o mínimo no script gerador **não altera** hashes já salvos nas variáveis de ambiente da Vercel. Caso você já tenha configurado anteriormente um hash gerado com menos de 12 caracteres, gere um novo hash com uma senha forte, atualize `APP_ACCESS_PASSWORD_HASH` na Vercel e faça um novo redeploy.

---

## 3. Variáveis de ambiente na Vercel

No painel da Vercel, abra o projeto **Classic Garage** → **Settings** → **Environment Variables** e cadastre:

| Variável | Obrigatória | Valor | Escopo |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Sim (para IA) | Sua chave do Google AI Studio | Production (e Preview se desejar testar) |
| `GEMINI_MODEL` | Não | `gemini-3.8-flash` (padrão) | Production / Preview |
| `GEMINI_FALLBACK_MODEL` | Não | `gemini-3.5-flash-lite` (padrão) | Production / Preview |
| `APP_ACCESS_PASSWORD_HASH` | Sim | Valor `scrypt:...` gerado pelo script | Production / Preview |
| `SESSION_SECRET` | Sim | Valor hexadecimal (≥ 32 bytes) gerado pelo script | Production / Preview |

> **Nunca** use prefixo `VITE_` para nenhuma dessas variáveis. Qualquer variável `VITE_*` é embutida no JavaScript público enviado ao navegador.

---

## 4. Publicação em produção

Depois de salvar as variáveis de ambiente na Vercel:

1. Faça um **Redeploy** da versão atual (ou envie seu commit/push manual para disparar o build).
2. Variáveis de ambiente alteradas só entram em vigor após um novo deploy.
3. Enquanto `APP_ACCESS_PASSWORD_HASH` ou `SESSION_SECRET` não estiverem configuradas, as rotas de IA retornam `HTTP 503` (falha fechada — nunca ficam abertas sem senha).

---

## 5. Teste local

Para testar localmente as funções `/api/*`:

1. Crie um arquivo `.env.local` (ignorado pelo Git) com as mesmas 5 variáveis acima (pode usar uma senha de teste gerada pelo script).
2. Use `vercel dev` para subir tanto o frontend quanto as rotas serverless localmente.
3. Abra o app, tente usar qualquer recurso de IA e confirme que a janela **Desbloquear Inteligência Artificial** aparece e autentica corretamente.

*(O `npm run dev` padrão do Vite não executa as rotas serverless em `api/`.)*

---

## 6. Uso em vários dispositivos (computador, celular e PWA)

- Cada navegador ou celular mantém sua própria sessão independente no cookie `cg_session`.
- Ao abrir um recurso de IA pela primeira vez em um dispositivo novo, o modal **Desbloquear Inteligência Artificial** será exibido uma única vez.
- Após informar a senha, o dispositivo permanece autenticado por até **30 dias**.
- Se você fechar e reabrir o app ou PWA, a sessão continua ativa sem precisar digitar a senha novamente (até expirar ou encerrar manualmente).

---

## 7. Encerrar sessão e invalidar todos os dispositivos

- **Somente neste dispositivo (limpeza local do cookie):** vá em **Configurações → Acesso à Inteligência Artificial → Encerrar sessão neste dispositivo**. O servidor responde com `Max-Age=0` para remover o cookie `cg_session` **apenas do navegador/dispositivo atual**. Se o aplicativo estiver offline ou a requisição falhar, a interface avisa que não foi possível confirmar o encerramento (pois o cookie `HttpOnly` não pode ser apagado pelo JavaScript).
- **Limitação da sessão stateless (sem lista de revogação individual):** não existe lista de sessões ou revogação individual no servidor. Um cookie que tenha sido copiado antes do logout pode continuar válido até a expiração (30 dias).
- **Em todos os dispositivos de uma vez (invalidação global / troca de senha / suspeita de comprometimento):**
  1. Na Vercel, substitua `SESSION_SECRET` por um novo valor gerado com `node scripts/hash-password.mjs`.
  2. Se também quiser trocar a senha, atualize `APP_ACCESS_PASSWORD_HASH`.
  3. Faça um **Redeploy**.
  4. Como os cookies são assinados com `SESSION_SECRET`, **todas as sessões anteriores ficam imediatamente inválidas** em todos os aparelhos.

---

## 8. Chave centralizada `GEMINI_API_KEY` e limitação do rate limit

- Todos os dispositivos autorizados compartilham a única `GEMINI_API_KEY` cadastrada no servidor. Nenhum usuário precisa criar conta no Google AI Studio ou informar chave própria.
- Para trocar a chave do Gemini ou atualizar os modelos no futuro (por exemplo, quando o Google lançar ou descontinuar versões), basta atualizar `GEMINI_API_KEY`, `GEMINI_MODEL` (padrão `gemini-3.8-flash`) ou `GEMINI_FALLBACK_MODEL` (padrão `gemini-3.5-flash-lite`) em **Settings → Environment Variables** na Vercel e fazer um **Redeploy** — sem precisar alterar o código. Prefixos `models/` são normalizados automaticamente pelo servidor.
- **Isolamento do rate limit de login:** a rota pública `/api/auth/login` usa um escopo de teto global separado das 5 rotas autenticadas de IA. Assim, tentativas de login sem senha não esgotam o teto de requisições das suas chamadas já autenticadas na mesma instância.
- **Limitação do rate limit em memória:** o projeto mantém o controle de taxa em memória (`api/_utils/requestGuard.ts` e o limitador do login) sem adicionar Redis, Upstash ou banco externo. Na infraestrutura serverless da Vercel, esses contadores valem **por instância** (não são globais entre múltiplas instâncias simultâneas ou *cold starts*). A proteção principal contra uso não autorizado e força bruta é a combinação de **autenticação obrigatória por cookie `HttpOnly` assinado**, `scrypt` e uma **senha forte com alta entropia** (12+ caracteres; idealmente frase-senha longa ou 16+ caracteres).
