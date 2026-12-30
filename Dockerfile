FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY lib lib
COPY server server
COPY client client
COPY deployments deployments
ENV PORT=8080 DATA_PATH=/data/delta.json
EXPOSE 8080
CMD ["node","server/index.js"]
