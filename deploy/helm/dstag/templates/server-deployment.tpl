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
      {{- if .Values.migrations.enabled }}
      initContainers:
        - name: migrate
          image: {{ include "dstag.serverImage" . }}
          imagePullPolicy: {{ .Values.server.image.pullPolicy | default .Values.imagePullPolicy }}
          args: ["init"]
          env:
            {{- include "dstag.databaseEnv" . | nindent 12 }}
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
      {{- end }}
      containers:
        - name: server
          image: {{ include "dstag.serverImage" . }}
          imagePullPolicy: {{ .Values.server.image.pullPolicy | default .Values.imagePullPolicy }}
          ports:
            - name: http
              containerPort: {{ .Values.server.port }}
          env:
            - name: DS_PORT
              value: {{ .Values.server.port | quote }}
            {{- include "dstag.databaseEnv" . | nindent 12 }}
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
          {{- if .Values.server.devinCliSecret }}
          volumeMounts:
            - name: devin-cli-auth
              mountPath: /home/node/.local/share/devin/credentials.toml
              subPath: credentials.toml
              readOnly: true
            - name: devin-cli-auth
              mountPath: /home/node/.config/devin/config.json
              subPath: config.json
              readOnly: true
      volumes:
        - name: devin-cli-auth
          secret:
            secretName: {{ .Values.server.devinCliSecret }}
          {{- end }}
{{- end }}
