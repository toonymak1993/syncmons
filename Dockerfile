FROM node:22-slim
WORKDIR /app
COPY package*.json ./
COPY scripts ./scripts
RUN npm ci --include=dev
COPY . .
RUN npm run build
ENV PORT=8080 DATA_DIR=/data
EXPOSE 8080
CMD ["npm", "start"]
