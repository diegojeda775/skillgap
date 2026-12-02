FROM node:22-alpine
RUN apk add --no-cache openssl
# Claude subscription calls (CLAUDE_CODE_OAUTH_TOKEN) go through the Claude Code CLI; see src/lib/analysis/claude-cli.ts.
# `claude --version` fails the build if the CLI can't run here.
RUN npm install -g @anthropic-ai/claude-code && claude --version
WORKDIR /app
COPY . .
RUN npm ci
RUN npm run build
EXPOSE 3000
CMD ["npm", "start"]
