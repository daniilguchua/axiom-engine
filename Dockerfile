FROM python:3.11-slim

LABEL maintainer="Daniil"
LABEL description="AXIOM Engine — AI-powered algorithm visualization"
LABEL version="1.3.0"

WORKDIR /app

# Install dependencies first for layer caching
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code
COPY . .

# Create non-root user
RUN useradd --create-home axiom && chown -R axiom:axiom /app
USER axiom

ENV HOST=0.0.0.0
EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:5000/health')" || exit 1

CMD ["python", "app.py"]