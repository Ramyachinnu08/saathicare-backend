FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
RUN mkdir -p uploads
EXPOSE 8080
CMD ["sh", "-c", "npm run migrate && node src/server.js"]
