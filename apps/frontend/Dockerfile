FROM node:22-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Public id baked into the bundle; empty leaves the Meta Pixel off.
ARG VITE_META_PIXEL_ID=
ENV VITE_META_PIXEL_ID=$VITE_META_PIXEL_ID
RUN npm run build

FROM nginx:1.27-alpine

COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
