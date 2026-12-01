import { Button } from '@heroui/react';
import React from 'react';
import { Copy, Download } from 'lucide-react';
import { useTheme } from '@/providers/ThemeProvider';
import ExportService from '@/services/export.service';

interface ExportButtonsProps {
  canvasData: string | undefined;
  includeBackground: boolean;
}

export default function ExportButtons({ canvasData, includeBackground }: ExportButtonsProps) {
  const { theme } = useTheme();
  const handleDownload = async () => {
    if (includeBackground) {
      const dataUrl = await ExportService.exportWithBackground(canvasData, theme);
      if (!dataUrl) return;

      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = 'canvas.png';
      a.click();
    } else {
      const a = document.createElement('a');
      a.href = canvasData || '';
      a.download = 'canvas.png';
      a.click();
    }
  };

  const handleCopy = async () => {
    if (!canvasData) return;

    if (includeBackground) {
      const blob = await ExportService.exportBlobWithBackground(canvasData, theme);
      if (blob) {
        const item = new ClipboardItem({ 'image/png': blob });
        navigator.clipboard.write([item]);
      }
      return;
    }

    const img = new Image();
    img.src = canvasData;
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      canvas.width = img.width;
      canvas.height = img.height;
      ctx?.drawImage(img, 0, 0);

      canvas.toBlob((blob) => {
        if (blob) {
          const item = new ClipboardItem({ 'image/png': blob });
          navigator.clipboard.write([item]);
        }
      });
    };
  };
  return (
    <div className={'flex flex-row gap-4 justify-between w-full'}>
      <Button variant={'outline'} size={'md'} className={'w-full'} onPress={handleDownload}>
        Download
        <Download className={'w-5 h-5'} />
      </Button>
      <Button variant={'outline'} size={'md'} className={'w-full'} onPress={handleCopy}>
        Copy
        <Copy className={'w-5 h-5'} />
      </Button>
    </div>
  );
}
