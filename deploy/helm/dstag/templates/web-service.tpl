{{- if .Values.web.enabled }}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "dstag.webName" . }}
  labels:
    {{- include "dstag.labels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "dstag.name" . }}-web
    app.kubernetes.io/component: web
spec:
  type: {{ .Values.web.service.type }}
  ports:
    - name: http
      port: {{ .Values.web.service.port }}
      targetPort: http
  selector:
    {{- include "dstag.selectorLabels" . | nindent 4 }}
    app.kubernetes.io/name: {{ include "dstag.name" . }}-web
    app.kubernetes.io/component: web
{{- end }}
