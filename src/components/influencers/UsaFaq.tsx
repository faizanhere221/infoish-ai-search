'use client'

import { useState } from 'react'
import { ChevronDown } from 'lucide-react'

const faqs = [
  {
    question: 'How do I find tech influencers in the USA?',
    answer:
      'Search the Infoishai creator directory and filter by United States. Browse verified tech influencers across YouTube, LinkedIn, X (Twitter), TikTok, and Instagram. Filter by niche and audience size to find the right creator for your campaign.',
  },
  {
    question: 'How much do American tech influencers charge?',
    answer:
      'US tech influencer rates vary by platform and audience size. YouTube: $1,000 to $5,000 per video for creators with 50K to 200K subscribers. LinkedIn: $500 to $2,000 per post. X (Twitter): $200 to $1,000 per thread.',
  },
  {
    question: 'Why should I work with US-based tech influencers?',
    answer:
      'The US has the largest tech buyer market globally. American tech influencers reach decision-makers at companies across Silicon Valley, New York, Austin, Seattle, and other tech hubs. Their audiences include developers, CTOs, product managers, and startup founders with purchasing authority.',
  },
  {
    question: 'Do I need a budget to use Infoishai?',
    answer:
      'You pay creators directly based on agreed rates. The Infoishai marketplace is free for brands and creators. You find, message and work with each other directly, with no sign-up or listing fees. When Infoishai runs a campaign for you, brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee. We confirm fees in writing before work starts. Infoishai tracks contracts and payments for each campaign.',
  },
  {
    question: 'What types of tech influencers are available in the USA?',
    answer:
      'Infoishai lists American creators covering AI and machine learning, SaaS and productivity tools, developer platforms, cloud and DevOps, cybersecurity, fintech, no-code tools, and more. Creators are active on YouTube, LinkedIn, X (Twitter), TikTok, and Instagram.',
  },
]

export default function UsaFaq() {
  const [openIndex, setOpenIndex] = useState<number | null>(0)

  return (
    <div className="space-y-4">
      {faqs.map((faq, index) => {
        const isOpen = openIndex === index
        return (
          <div key={faq.question} className="border border-gray-200 rounded-xl overflow-hidden bg-white">
            <button
              onClick={() => setOpenIndex(isOpen ? null : index)}
              aria-expanded={isOpen}
              className="w-full flex items-center justify-between gap-4 px-5 py-4 text-left min-h-[48px]"
            >
              <span className="font-semibold text-gray-900">{faq.question}</span>
              <ChevronDown
                className={`w-5 h-5 flex-shrink-0 text-gray-500 transition-transform ${isOpen ? 'rotate-180' : ''}`}
              />
            </button>
            {isOpen && (
              <div className="px-5 pb-5 text-gray-600 leading-relaxed">{faq.answer}</div>
            )}
          </div>
        )
      })}
    </div>
  )
}
