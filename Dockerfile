FROM rust:1.100-slim-bookworm AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*
COPY src-tauri/Cargo.toml src-tauri/Cargo.lock ./src-tauri/
COPY src-tauri/src ./src-tauri/src
COPY src-tauri/build.rs ./src-tauri/build.rs
WORKDIR /app/src-tauri
ARG LGO_SIDIAN_OCR_ONNX=false
RUN if [ "$LGO_SIDIAN_OCR_ONNX" = "true" ]; then \
      cargo build --release --no-default-features --features server,ocr-onnx --bin lgo-sidian-server; \
    else \
      cargo build --release --no-default-features --features server --bin lgo-sidian-server; \
    fi

FROM debian:bookworm-slim
WORKDIR /app
# Recherche : texte natif des PDF indexé page par page (lopdf, dans le binaire).
# Aucun modèle ni runtime ONNX dans l'image. Un build OCR doit être activé
# explicitement et reçoit modèles/runtime depuis des volumes opérateur.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/src-tauri/target/release/lgo-sidian-server /usr/local/bin/lgo-sidian-server
ENV LGO_SIDIAN_VAULT=/app/vault
ENV LGO_SIDIAN_BIND=0.0.0.0:8000
ENV LGO_SIDIAN_OCR_MODELS_DIR=
ENV ORT_DYLIB_PATH=
RUN mkdir -p /app/vault
EXPOSE 8000
CMD ["lgo-sidian-server"]
