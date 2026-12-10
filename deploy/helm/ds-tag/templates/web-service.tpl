{{- if .Values.web.enabled }}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "ds-tag.webName" . }}
  labels:
    {{- include "ds-tag.labels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "ds-tag.name" . }}-web
    app.kubernetes.io/component: web
spec:
  type: {{ .Values.web.service.type }}
  ports:
    - name: http
      port: {{ .Values.web.service.port }}
      targetPort: http
  selector:
    {{- include "ds-tag.selectorLabels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "ds-tag.name" . }}-web
    app.kubernetes.io/component: web
{{- end }}
