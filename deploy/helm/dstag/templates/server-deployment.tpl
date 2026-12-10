{{- if .Values.server.enabled }}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "dstag.serverName" . }}
  labels:
    {{- include "dstag.labels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "dstag.name" . }}-server
    app.kubernetes.io/component: server
spec:
  replicas: {{ .Values.server.replicaCount }}
  strategy:
    type: Recreate
  selector:
    matchLabels:
      {{- include "dstag.selectorLabels" . | nindent 6 }}
      app.kubernetes.io/name: {{ include "dstag.name" . }}-server
      app.kubernetes.io/component: server
  template:
    metadata:
      labels:
        {{- include "dstag.selectorLabels" . | nindent 8 }}
        app.kubernetes.io/name: {{ include "dstag.name" . }}-server
        app.kubernetes.io/component: server
    spec:
      {{- include "dstag.imagePullSecrets" . | nindent 6 }}
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        runAsGroup: 1000
        fsGroup: 1000
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: server
          image: {{ include "dstag.serverImage" . }}
          imagePullPolicy: {{ .Values.server.image.pullPolicy | default .Values.imagePullPolicy }}
          ports:
            - name: http
              containerPort: {{ .Values.server.port }}
          env:
            - name: NODE_ENV
              value: "production"
            - name: PORT
              value: {{ .Values.server.port | quote }}
            - name: ROUTER_JOURNAL_DIR
              value: {{ .Values.server.journalDir | quote }}
            {{- with .Values.server.pgliteDir }}
            - name: DSTAG_PGLITE_DIR
              value: {{ . | quote }}
            {{- end }}
            {{- if .Values.externalDatabase.existingSecret }}
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: {{ .Values.externalDatabase.existingSecret }}
                  key: {{ .Values.externalDatabase.secretKey }}
            {{- else if .Values.externalDatabase.url }}
            - name: DATABASE_URL
              value: {{ .Values.externalDatabase.url | quote }}
            {{- else if .Values.postgresql.enabled }}
            - name: POSTGRES_USER
              value: {{ .Values.postgresql.auth.username | quote }}
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: {{ include "dstag.postgresSecretName" . }}
                  key: {{ .Values.postgresql.auth.passwordKey }}
            - name: DATABASE_URL
              value: postgres://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@{{ include "dstag.postgresName" . }}:{{ .Values.postgresql.service.port }}/{{ .Values.postgresql.auth.database }}
            {{- end }}
            {{- range $k, $v := .Values.server.env }}
            - name: {{ $k }}
              value: {{ $v | quote }}
            {{- end }}
          {{- if or .Values.server.secrets.existingSecret .Values.server.secrets.create }}
          envFrom:
            - secretRef:
                name: {{ include "dstag.appSecretName" . }}
          {{- end }}
          livenessProbe:
            {{- toYaml .Values.server.livenessProbe | nindent 12 }}
          readinessProbe:
            {{- toYaml .Values.server.readinessProbe | nindent 12 }}
          resources:
            {{- toYaml .Values.server.resources | nindent 12 }}
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop:
                - ALL
          volumeMounts:
            - name: journals
              mountPath: {{ .Values.server.journalDir }}
            {{- if .Values.server.devinCliSecret }}
            - name: devin-cli-auth
              mountPath: /home/node/.local/share/devin/credentials.toml
              subPath: credentials.toml
              readOnly: true
            - name: devin-cli-auth
              mountPath: /home/node/.config/devin/config.json
              subPath: config.json
              readOnly: true
            {{- end }}
      volumes:
        {{- if .Values.server.devinCliSecret }}
        - name: devin-cli-auth
          secret:
            secretName: {{ .Values.server.devinCliSecret }}
        {{- end }}
        - name: journals
          {{- if .Values.server.persistence.enabled }}
          persistentVolumeClaim:
            claimName: {{ include "dstag.journalClaimName" . }}
          {{- else }}
          emptyDir: {}
          {{- end }}
{{- end }}
