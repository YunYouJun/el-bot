FROM node:24.18.0-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY sdk/ ./sdk/
COPY bridge.mjs ./
USER node
RUN node --input-type=module -e "import { loginWithPkce, YunleTodoClient } from './sdk/index.js'; if (!loginWithPkce || !YunleTodoClient) process.exit(1)"
ENTRYPOINT ["node", "bridge.mjs"]
CMD ["serve"]
