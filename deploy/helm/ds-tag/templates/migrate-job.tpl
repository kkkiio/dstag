{{- if and .Values.migrations.enabled (or .Values.postgresql.enabled .Values.externalDatabase.url .Values.externalDatabase.existingSecret) }}
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ include "ds-tag.fullname" . }}-migrate
  labels:
    {{- include "ds-tag.labels" . | nindent 4 }}
    app.kubernetes.io/component: migrations
spec:
  backoffLimit: {{ .Values.migrations.backoffLimit }}
  ttlSecondsAfterFinished: {{ .Values.migrations.ttlSecondsAfterFinished }}
  template:
    metadata:
      labels:
        {{- include "ds-tag.selectorLabels" . | nindent 8 }}
        app.kubernetes.io/component: migrations
    spec:
      {{- include "ds-tag.imagePullSecrets" . | nindent 6 }}
      restartPolicy: Never
      initContainers:
        - name: export-schema
          image: {{ include "ds-tag.serverImage" . }}
          imagePullPolicy: {{ .Values.server.image.pullPolicy | default .Values.imagePullPolicy }}
          command: ["sh", "-c", "cp /app/migrations/schema.sql /schema/schema.sql"]
          securityContext:
            runAsNonRoot: true
            runAsUser: 1000
            allowPrivilegeEscalation: false
            capabilities:
              drop:
                - ALL
          volumeMounts:
            - name: schema
              mountPath: /schema
      containers:
        - name: psql
          image: {{ include "ds-tag.postgresImage" . }}
          imagePullPolicy: {{ .Values.postgresql.image.pullPolicy }}
          command:
            - sh
            - -c
            {{- if or .Values.externalDatabase.url .Values.externalDatabase.existingSecret }}
            - until psql "$DATABASE_URL" -c 'select 1' >/dev/null 2>&1; do echo "waiting for database"; sleep 2; done; psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f /schema/schema.sql
            {{- else }}
            - until pg_isready -h "$PGHOST" -p "$PGPORT" -U "$PGUSER" -d "$PGDATABASE" -t 3; do echo "waiting for postgres"; sleep 2; done; psql -v ON_ERROR_STOP=1 -f /schema/schema.sql
            {{- end }}
          env:
            {{- if .Values.externalDatabase.existingSecret }}
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: {{ .Values.externalDatabase.existingSecret }}
                  key: {{ .Values.externalDatabase.secretKey }}
            {{- else if .Values.externalDatabase.url }}
            - name: DATABASE_URL
              value: {{ .Values.externalDatabase.url | quote }}
            {{- else }}
            - name: PGHOST
              value: {{ include "ds-tag.postgresName" . }}
            - name: PGPORT
              value: {{ .Values.postgresql.service.port | quote }}
            - name: PGUSER
              value: {{ .Values.postgresql.auth.username | quote }}
            - name: PGDATABASE
              value: {{ .Values.postgresql.auth.database | quote }}
            - name: PGPASSWORD
              valueFrom:
                secretKeyRef:
                  name: {{ include "ds-tag.postgresSecretName" . }}
                  key: {{ .Values.postgresql.auth.passwordKey }}
            {{- end }}
            - name: PGCONNECT_TIMEOUT
              value: "15"
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop:
                - ALL
          volumeMounts:
            - name: schema
              mountPath: /schema
      volumes:
        - name: schema
          emptyDir: {}
{{- end }}
