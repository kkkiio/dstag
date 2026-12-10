{{- if .Values.web.enabled }}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "dstag.webName" . }}
  labels:
    {{- include "dstag.labels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "dstag.name" . }}-web
    app.kubernetes.io/component: web
spec:
  replicas: {{ .Values.web.replicaCount }}
  selector:
    matchLabels:
      {{- include "dstag.selectorLabels" . | nindent 6 }}
      app.kubernetes.io/name: {{ include "dstag.name" . }}-web
      app.kubernetes.io/component: web
  template:
    metadata:
      labels:
        {{- include "dstag.selectorLabels" . | nindent 8 }}
        app.kubernetes.io/name: {{ include "dstag.name" . }}-web
        app.kubernetes.io/component: web
    spec:
      {{- include "dstag.imagePullSecrets" . | nindent 6 }}
      securityContext:
        runAsNonRoot: true
        runAsUser: 101
        runAsGroup: 101
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: web
          image: {{ include "dstag.webImage" . }}
          imagePullPolicy: {{ .Values.web.image.pullPolicy | default .Values.imagePullPolicy }}
          ports:
            - name: http
              containerPort: 8080
          env:
            - name: API_UPSTREAM
              value: {{ include "dstag.apiUpstream" . | quote }}
            {{- range $k, $v := .Values.web.env }}
            - name: {{ $k }}
              value: {{ $v | quote }}
            {{- end }}
          livenessProbe:
            httpGet:
              path: /healthz
              port: http
            initialDelaySeconds: 5
            periodSeconds: 30
          readinessProbe:
            httpGet:
              path: /healthz
              port: http
            initialDelaySeconds: 3
            periodSeconds: 10
          resources:
            {{- toYaml .Values.web.resources | nindent 12 }}
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop:
                - ALL
{{- end }}
