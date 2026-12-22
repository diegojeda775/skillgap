FROM node:22-alpine
RUN apk add --no-cache openssl
# Applying automatically fills in application forms in a headless Chromium (playwright-core); see src/lib/apply.
RUN apk add --no-cache chromium nss freetype harfbuzz font-noto && chromium --version
ENV CHROMIUM_PATH=/usr/bin/chromium
# Claude subscription calls (CLAUDE_CODE_OAUTH_TOKEN) go through the Claude Code CLI; see src/lib/analysis/claude-cli.ts.
# `claude --version` fails the build if the CLI can't run here.
RUN npm install -g @anthropic-ai/claude-code && claude --version
WORKDIR /app
COPY . .
RUN npm ci
RUN npm run build
EXPOSE 3000
CMD ["npm", "start"]
