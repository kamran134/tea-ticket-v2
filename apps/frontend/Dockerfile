FROM node:22-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Public ids baked into the bundle; empty leaves that analytics tool off.
ARG VITE_META_PIXEL_ID=
ARG VITE_CLARITY_PROJECT_ID=
ENV VITE_META_PIXEL_ID=$VITE_META_PIXEL_ID VITE_CLARITY_PROJECT_ID=$VITE_CLARITY_PROJECT_ID
# Staging ('false') or production ('true'). No default: the build fails without it.
ARG SEO_INDEXING_ENABLED
RUN npm run build && sh scripts/apply-seo-indexing.sh "$SEO_INDEXING_ENABLED" dist /app/seo-indexing.conf

FROM nginx:1.27-alpine

COPY --from=builder /app/dist /usr/share/nginx/html
COPY --from=builder /app/seo-indexing.conf /etc/nginx/seo-indexing.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
